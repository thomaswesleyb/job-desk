// Pure parsing and classification for the job-search sheet. No DOM, no network.

export const TECH = "Software / AI engineering";
export const RESEARCH = "Policy research & analysis";
export const GOV = "Government & intelligence";
export const TRACKS = [TECH, RESEARCH, GOV];

export const GOV_ORGS = new Set([
  "DIA", "NSA", "Senate", "State Department", "CDAO", "Marine Corps", "Federal", "Air Force",
  "Navy", "Helsinki Commission", "CRS", "you know who", "you know who v2",
]);
// Full federal agency names as USAJOBS writes them, e.g. "U.S. Army Intelligence and Security Command".
export const GOV_NAME = /\b(Department of|Agency|Bureau|Administration|Command|Commission|Inspector General|Army|Navy|Naval|Air Force|Marine Corps|Coast Guard|Treasury|Federal|U\.S\.|Office of)\b/;
export const TECH_WORDS = ["SE2", "SWE", "SE ", "FDS", "FDE", "Engineer", "NLP"];
export const RUSSIA_WORDS = ["Russia", "Europe", "Language"];
export const RUSSIA_ORGS = new Set(["ISW", "Helsinki Commission"]);
export const JOB_EVENT =
  /interview|screen|assessment|deadline|recruit|offer|application|onsite|hiring|DLPT|polygraph|fitness test|writing test|start date/i;

const REQUIRED = ["Company", "Title", "Date applied", "CL?", "1st rd", "2nd", "Offer"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAY_MS = 864e5;

/** Split CSV text into rows of cells, honouring quoted fields and "" escapes. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim()));
}

/**
 * Parse "2/8", "02/08/2026" or "8-Feb". Returns a Date, null for an intentionally blank
 * cell ("", "-", "N/A", "na"), or undefined when the text is not a date we understand.
 * A yearless date takes today's year, or last year if that is more than a week ahead.
 */
export function parseDate(raw, today) {
  const s = (raw || "").trim();
  if (!s || /^(-|n\/?a)$/i.test(s)) return null;
  let month;
  let day;
  let year;
  let m = s.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/);
  if (m) { month = Number(m[1]) - 1; day = Number(m[2]); year = m[3]; }
  else if ((m = s.match(/^(\d{1,2})-([A-Za-z]{3})(?:-(\d{2,4}))?$/))) {
    month = MONTHS.indexOf(m[2].toLowerCase()); day = Number(m[1]); year = m[3];
  } else return undefined;
  if (month < 0 || month > 11 || day < 1 || day > 31) return undefined;
  if (year) return new Date(year.length === 2 ? 2000 + Number(year) : Number(year), month, day);
  const date = new Date(today.getFullYear(), month, day);
  if (date - today > 7 * DAY_MS) date.setFullYear(today.getFullYear() - 1);
  return date;
}

/** The furthest pipeline outcome a row reached. */
export function stageOf(row) {
  if (row.offer === "Y") return "Offer";
  if (!row.r1) return "Pending";
  if (row.r1 !== "Y") return "No interview";
  if (row.r2 === "Y") return "Ended after 2nd round";
  if (!row.r2 && !row.offer) return "In process";
  return "Ended after 1st round";
}

export function trackOf(company, title) {
  if (GOV_ORGS.has(company) || GOV_NAME.test(company)) return GOV;
  if (TECH_WORDS.some((w) => title.includes(w))) return TECH;
  return RESEARCH;
}

/**
 * Turn the sheet's CSV export into application records.
 * Throws when the sheet is empty or missing a required column.
 */
export function toApps(csvText, today) {
  const rows = parseCsv(csvText);
  if (rows.length < 2) throw new Error("The sheet has no application rows.");
  const head = rows[0].map((h) => h.trim());
  const missing = REQUIRED.filter((name) => !head.includes(name));
  if (missing.length) throw new Error(`The sheet is missing columns: ${missing.join(", ")}.`);
  const get = (r, name) => (head.includes(name) ? (r[head.indexOf(name)] || "").trim() : "");
  return rows.slice(1).map((r) => {
    let company = get(r, "Company");
    let title = get(r, "Title");
    if (company === "AI Natsec researcher") [company, title] = [title, company];
    const app = {
      company, title,
      appliedRaw: get(r, "Date applied"),
      applied: parseDate(get(r, "Date applied"), today),
      response: parseDate(get(r, "Response date"), today) || null,
      location: get(r, "Location"),
      coverLetter: /^y/i.test(get(r, "CL?")),
      r1: get(r, "1st rd"), r2: get(r, "2nd"), offer: get(r, "Offer"),
    };
    app.track = trackOf(company, title);
    app.russia = RUSSIA_ORGS.has(company) || RUSSIA_WORDS.some((w) => title.includes(w));
    app.stage = stageOf(app);
    app.interviewed = app.r1 === "Y";
    app.decided = !["Pending", "In process"].includes(app.stage);
    return app;
  });
}

/** Interview rate among decided applications. */
export function rate(apps) {
  const decided = apps.filter((a) => a.decided);
  return { hits: decided.filter((a) => a.interviewed).length, n: decided.length };
}

/**
 * Undecided applications quiet for at least `days`, oldest first. In-process roles count
 * from their response date when there is one.
 */
export function followUps(apps, days, today) {
  return apps
    .filter((a) => !a.decided && a.applied)
    .map((a) => {
      const since = a.stage === "In process" && a.response ? a.response : a.applied;
      return { ...a, quietDays: Math.round((today - since) / DAY_MS) };
    })
    .filter((a) => a.quietDays >= days)
    // oxlint-disable-next-line unicorn/no-array-sort -- fresh array from map(); tests run on Node 18, which lacks toSorted()
    .sort((x, y) => y.quietDays - x.quietDays);
}

/** True when a calendar event looks job-related or names a company from the sheet. */
export function isJobEvent(event, companies) {
  const text = `${event.summary || ""} ${event.description || ""}`;
  if (JOB_EVENT.test(text)) return true;
  return companies
    .filter((c) => c.length >= 3 && !/^(you know who|https?:)/i.test(c))
    .some((c) => new RegExp(`\\b${c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(text));
}

/** True when the sheet already has a row for this USAJOBS posting (same title and agency). */
/** True when `data` has the shape job-puller's --json output has: a `generated` date and a `jobs` list. */
export function isPostingsFile(data) {
  return typeof data?.generated === "string" && /^\d{4}-\d{2}-\d{2}/.test(data.generated) && Array.isArray(data.jobs);
}

/** The most recently generated of several postings files (nulls skipped); on a tie, the earliest listed. */
export function newestPostings(files) {
  let newest = null;
  for (const file of files) {
    if (file && (!newest || file.generated > newest.generated)) newest = file;
  }
  return newest;
}

export function isInSheet(posting, apps) {
  return apps.some((a) => a.company === posting.organization && a.title === posting.title);
}

/** M/D/YYYY, the form Google Sheets reads as a date when entered as a user would. */
export function sheetDate(date) {
  return `${date.getMonth() + 1}/${date.getDate()}/${date.getFullYear()}`;
}

/**
 * A row for the main tab recording an application to a USAJOBS posting, laid out to match
 * the sheet's own header row. Columns this app doesn't know stay blank, so the row is Pending.
 */
export function appliedRow(header, posting, coverLetter, today) {
  const values = {
    "Company": posting.organization,
    "Title": posting.title,
    "Date applied": sheetDate(today),
    "Location": posting.location,
    "CL?": coverLetter ? "Y" : "N",
  };
  return header.map((name) => values[String(name).trim()] ?? "");
}

export const NOT_RELEVANT_TAB = "Not relevant";
export const NO_REASON = "No reason given";
// Quick picks in the "Not relevant" menu; "Other…" opens a dialog for anything else.
export const NOT_RELEVANT_REASONS = [
  "Too senior", "Too junior", "Wrong field", "Wrong location", "Pay too low",
  "Needs a degree or license I don't have", "Clearance or eligibility I can't meet",
];
export const NOT_RELEVANT_HEADER = [
  "ID", "Dismissed on", "Why not relevant", "Title", "Organization", "Department", "Track", "Score",
  "Grade", "Pay", "Location", "Clearance", "Close date", "Match reasons", "URL",
];

/** Columns of NOT_RELEVANT_HEADER that an existing tab's header row lacks, in header order. */
export function missingColumns(header) {
  const have = new Set(header.map((name) => String(name).trim()));
  return NOT_RELEVANT_HEADER.filter((name) => !have.has(name));
}

/**
 * A "Not relevant" row laid out to match the tab's header: why you dismissed the posting, plus
 * its features as job-puller scored them, for training better ranking later.
 */
export function notRelevantRow(header, posting, reason, today) {
  const values = {
    "ID": posting.id,
    "Dismissed on": sheetDate(today),
    "Why not relevant": reason.trim() || NO_REASON,
    "Title": posting.title,
    "Organization": posting.organization,
    "Department": posting.department,
    "Track": posting.track,
    "Score": posting.score,
    "Grade": posting.grade,
    "Pay": posting.pay,
    "Location": posting.location,
    "Clearance": posting.clearance,
    "Close date": posting.closeDate,
    "Match reasons": (posting.reasons || []).join("; "),
    "URL": posting.url,
  };
  return header.map((name) => values[String(name).trim()] ?? "");
}

const WORD_SYNONYMS = { naval: "navy", marines: "marine", dept: "department", us: "" };
const ORG_IGNORED = new Set([
  "the", "of", "and", "for", "united", "states", "department", "office", "national", "federal",
  "intelligence", "defense", "security", "center", "command", "activity", "administration",
  "agency", "bureau", "service", "services", "commission", "council", "institute", "central",
]);
const ACRONYM_SKIP = new Set(["of", "the", "and", "for", "us"]);
const TITLE_IGNORED = new Set(["of", "the", "and", "for", "a", "an", "to", "in", "i", "ii", "iii", "iv"]);

function words(text) {
  return String(text || "").toLowerCase().replaceAll("u.s.", "us").split(/[^a-z0-9]+/).filter(Boolean);
}

/** Distinctive words of an organization name plus its acronyms ("National Security Agency" → nsa). */
export function orgKeys(name) {
  const keys = new Set();
  for (const segment of String(name || "").split(/[/,;]/)) {
    const ws = words(segment).map((w) => WORD_SYNONYMS[w] ?? w).filter(Boolean);
    const initials = ws.filter((w) => !ACRONYM_SKIP.has(w)).map((w) => w[0]).join("");
    if (initials.length >= 2) keys.add(initials);
    for (const w of ws) if (!ORG_IGNORED.has(w)) keys.add(w);
  }
  return keys;
}

/** Share of the shorter title's words that also appear in the other title (0–1). */
export function titleOverlap(a, b) {
  const x = new Set(words(a).filter((w) => !TITLE_IGNORED.has(w)));
  const y = new Set(words(b).filter((w) => !TITLE_IGNORED.has(w)));
  if (!x.size || !y.size) return 0;
  let shared = 0;
  for (const w of x) if (y.has(w)) shared++;
  return shared / Math.min(x.size, y.size);
}

/**
 * Sheet rows that are probably this USAJOBS posting under different wording, e.g. "Navy /
 * Intelligence Specialist" for "Naval Intelligence Activity / INTELLIGENCE SPECIALIST".
 * The agency must share a distinctive word or acronym and most title words must match.
 * Best match first.
 */
export function likelyApplications(posting, apps, minOverlap = 0.6) {
  const postingOrg = new Set([...orgKeys(posting.organization), ...orgKeys(posting.department)]);
  return apps
    .filter((a) => [...orgKeys(a.company)].some((k) => postingOrg.has(k)))
    .map((a) => ({ app: a, overlap: titleOverlap(a.title, posting.title) }))
    .filter((m) => m.overlap >= minOverlap)
    // oxlint-disable-next-line unicorn/no-array-sort -- fresh array from map(); tests run on Node 18, which lacks toSorted()
    .sort((m, n) => n.overlap - m.overlap)
    .map((m) => m.app);
}
