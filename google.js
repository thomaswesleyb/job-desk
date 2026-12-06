// Google sign-in (Google Identity Services token flow) and the Drive/Calendar REST calls.
// The access token lives only in memory and is never stored.

const SCOPES = [
  "https://www.googleapis.com/auth/drive.readonly",
  "https://www.googleapis.com/auth/drive.appdata",
  "https://www.googleapis.com/auth/calendar.readonly",
  "https://www.googleapis.com/auth/spreadsheets",
].join(" ");
const DRIVE = "https://www.googleapis.com/drive/v3";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3";
const CALENDAR = "https://www.googleapis.com/calendar/v3";
const SHEETS = "https://sheets.googleapis.com/v4/spreadsheets";
// Holds the task list and the postings matched to existing sheet rows. The name predates the latter.
const STATE_FILE = "tasks.json";

/** A failed Google API call. `status` is the HTTP status (0 for network failures). */
export class GoogleError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
  get needsSignIn() { return this.status === 401; }
}

let token = null;
let tokenExpiry = 0;
let tokenClient = null;
let pending = null;

function loadGis() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://accounts.google.com/gsi/client";
    s.addEventListener("load", () => resolve());
    s.addEventListener("error", () => reject(new GoogleError("Couldn't load Google sign-in. Check your connection or ad blocker.", 0)));
    document.head.append(s);
  });
}

/** Load Google Identity Services and prepare the token client. */
export async function initAuth(clientId) {
  await loadGis();
  tokenClient = window.google.accounts.oauth2.initTokenClient({
    client_id: clientId,
    scope: SCOPES,
    callback: (resp) => pending?.onToken(resp),
    error_callback: (err) => pending?.reject(new GoogleError(`Google sign-in was closed (${err.type}).`, 401)),
  });
}

/** Open Google's consent popup (call from a click). Resolves once a token is granted. */
export function signIn() {
  return new Promise((resolve, reject) => {
    pending = { reject, onToken: (resp) => {
      if (resp.error) return reject(new GoogleError(`Google sign-in failed: ${resp.error_description || resp.error}.`, 401));
      const granted = SCOPES.split(" ").every((s) => window.google.accounts.oauth2.hasGrantedAllScopes(resp, s));
      if (!granted) {
        return reject(new GoogleError("Sign-in needs Drive, app data, Calendar and Sheets access. Tick all the boxes on Google's consent screen.", 403));
      }
      token = resp.access_token;
      tokenExpiry = Date.now() + (Number(resp.expires_in) - 60) * 1000;
      resolve();
    } };
    tokenClient.requestAccessToken({ prompt: "" });
  });
}

export function signOut() {
  if (token) window.google.accounts.oauth2.revoke(token, () => {});
  token = null;
  tokenExpiry = 0;
}

export const isSignedIn = () => Boolean(token) && Date.now() < tokenExpiry;

/** Use an access token obtained elsewhere (the daily workflow gets one for a service account). */
export function useAccessToken(accessToken, expiresInSeconds) {
  token = accessToken;
  tokenExpiry = Date.now() + expiresInSeconds * 1000;
}

async function request(url, options = {}) {
  if (!isSignedIn()) throw new GoogleError("Your Google session expired. Sign in again.", 401);
  let res;
  try {
    res = await fetch(url, { ...options, headers: { Authorization: `Bearer ${token}`, ...options.headers } });
  } catch {
    throw new GoogleError("Couldn't reach Google. Check your connection.", 0);
  }
  if (res.status === 401) { token = null; throw new GoogleError("Your Google session expired. Sign in again.", 401); }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new GoogleError(`Google returned ${res.status}: ${body.error?.message || res.statusText}.`, res.status);
  }
  return res;
}

/** Name and last-modified time of the sheet: a cheap call for polling. */
export async function sheetMeta(fileId) {
  const res = await request(`${DRIVE}/files/${encodeURIComponent(fileId)}?fields=name,modifiedTime`);
  return res.json();
}

/** The sheet's first tab exported as CSV. */
export async function sheetCsv(fileId) {
  const res = await request(`${DRIVE}/files/${encodeURIComponent(fileId)}/export?mimeType=text/csv`);
  return res.text();
}

/** A JSON file's contents from Drive, by file ID. */
export async function driveJson(fileId) {
  const res = await request(`${DRIVE}/files/${encodeURIComponent(fileId)}?alt=media`);
  try {
    return await res.json();
  } catch {
    throw new GoogleError("The postings file in Drive isn't valid JSON. Re-run the daily workflow.", 0);
  }
}

/** Calendar events between two Dates, recurring events expanded. */
export async function events(from, to, calendarId = "primary") {
  const q = new URLSearchParams({
    timeMin: from.toISOString(), timeMax: to.toISOString(),
    singleEvents: "true", orderBy: "startTime", maxResults: "100",
  });
  const res = await request(`${CALENDAR}/calendars/${encodeURIComponent(calendarId)}/events?${q}`);
  return (await res.json()).items || [];
}

const a1 = (tab, cells) => encodeURIComponent(`'${tab.replaceAll("'", "''")}'!${cells}`);

/** The spreadsheet's tabs in display order. */
export async function sheetTabs(fileId) {
  const res = await request(`${SHEETS}/${encodeURIComponent(fileId)}?fields=sheets.properties(sheetId,title,index)`);
  const { sheets = [] } = await res.json();
  const tabs = sheets.map((s) => s.properties);
  // oxlint-disable-next-line unicorn/no-array-sort -- sorts a fresh array; also runs on Node 18, which lacks toSorted()
  tabs.sort((x, y) => x.index - y.index);
  return tabs;
}

/** Cell values (as displayed) from one tab; [] when the range is empty. */
export async function readCells(fileId, tab, cells) {
  const res = await request(`${SHEETS}/${encodeURIComponent(fileId)}/values/${a1(tab, cells)}`);
  return (await res.json()).values || [];
}

/**
 * Append one row below a tab's data. "USER_ENTERED" parses dates the way typing them would;
 * "RAW" stores every value exactly as given.
 */
export async function appendRow(fileId, tab, row, input) {
  const q = new URLSearchParams({ valueInputOption: input, insertDataOption: "INSERT_ROWS" });
  await request(`${SHEETS}/${encodeURIComponent(fileId)}/values/${a1(tab, "A1")}:append?${q}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ values: [row] }),
  });
}

/** Overwrite cells starting at `cells` (e.g. "A1") with rows of values, stored as given. */
export async function writeCells(fileId, tab, cells, rows) {
  await request(`${SHEETS}/${encodeURIComponent(fileId)}/values/${a1(tab, cells)}?valueInputOption=RAW`, {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ values: rows }),
  });
}

/** Delete one row (1-based) from the tab with this numeric sheetId. */
export async function deleteRow(fileId, sheetId, row) {
  await request(`${SHEETS}/${encodeURIComponent(fileId)}:batchUpdate`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ requests: [{ deleteDimension: { range: { sheetId, dimension: "ROWS", startIndex: row - 1, endIndex: row } } }] }),
  });
}

/** Add a tab at the end of the spreadsheet. */
export async function addTab(fileId, title) {
  await request(`${SHEETS}/${encodeURIComponent(fileId)}:batchUpdate`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ requests: [{ addSheet: { properties: { title } } }] }),
  });
}

let stateFileId = null;

/** Read tasks and matched postings from the app's hidden Drive folder; empty when nothing is saved yet. */
export async function loadAppState() {
  const q = new URLSearchParams({ spaces: "appDataFolder", q: `name='${STATE_FILE}'`, fields: "files(id)" });
  const list = await (await request(`${DRIVE}/files?${q}`)).json();
  stateFileId = list.files?.[0]?.id || null;
  if (!stateFileId) return { tasks: [], matchedPostings: [] };
  const data = await (await request(`${DRIVE}/files/${stateFileId}?alt=media`)).json();
  return {
    tasks: Array.isArray(data.tasks) ? data.tasks : [],
    matchedPostings: Array.isArray(data.matchedPostings) ? data.matchedPostings.map(String) : [],
  };
}

/** Replace the saved app state. Creates the hidden file on first save. */
export async function saveAppState({ tasks, matchedPostings }) {
  const body = JSON.stringify({ tasks, matchedPostings });
  if (stateFileId) {
    await request(`${UPLOAD}/files/${stateFileId}?uploadType=media`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body,
    });
    return;
  }
  const form = new FormData();
  form.append("metadata", new Blob([JSON.stringify({ name: STATE_FILE, parents: ["appDataFolder"] })], { type: "application/json" }));
  form.append("file", new Blob([body], { type: "application/json" }));
  const created = await (await request(`${UPLOAD}/files?uploadType=multipart&fields=id`, { method: "POST", body: form })).json();
  stateFileId = created.id;
}
