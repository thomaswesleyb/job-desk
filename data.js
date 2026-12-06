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

// ---------- daily email ----------

export const FOLLOW_UP_DAYS = 21;
export const INTERVIEW_DAYS = 4;
const DEADLINE_EVENT = /deadline|\bdue\b/i;

const isoDay = (date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const eventStart = (event) =>
  event.start?.dateTime ? new Date(event.start.dateTime) : event.start?.date ? new Date(`${event.start.date}T00:00`) : null;
const byKey = (key) => (a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0);

function sortedBy(items, key) {
  const copy = [...items];
  // oxlint-disable-next-line unicorn/no-array-sort -- sorts a copy; tests run on Node 18, which lacks toSorted()
  copy.sort(byKey(key));
  return copy;
}

function briefEvent(event, start) {
  return {
    start: event.start.dateTime || event.start.date,
    allDay: !event.start.dateTime,
    title: event.summary || "(no title)",
    location: event.location || "",
    url: typeof event.htmlLink === "string" && event.htmlLink.startsWith("https://") ? event.htmlLink : "",
    day: isoDay(start),
  };
}

function briefPosting(job) {
  const url = typeof job.url === "string" && job.url.startsWith("https://") ? job.url : "";
  return { title: job.title, organization: job.organization, closeDate: job.closeDate, score: job.score, url };
}

/**
 * What the daily email says about the job search, as plain JSON-ready data.
 *
 * `events` are Google Calendar events from today onward; `postings` is job-puller's output (or null);
 * `dismissed` holds the posting IDs in the Not relevant tab. `today` is local midnight.
 */
export function jobBrief({ apps, events, postings, dismissed, today }) {
  const companies = apps.map((a) => a.company);
  const interviewEnd = new Date(today.getTime() + INTERVIEW_DAYS * DAY_MS);
  const soonDays = postings?.closingSoonDays ?? 7;
  const deadlineEnd = new Date(today.getTime() + (soonDays + 1) * DAY_MS);
  const interviews = [];
  const deadlines = [];
  for (const event of events) {
    const start = eventStart(event);
    if (!start || start < today || !isJobEvent(event, companies)) continue;
    const isDeadline = DEADLINE_EVENT.test(event.summary || "");
    if (isDeadline && start < deadlineEnd) deadlines.push({ kind: "calendar", date: isoDay(start), ...briefEvent(event, start) });
    else if (!isDeadline && start < interviewEnd) interviews.push(briefEvent(event, start));
  }
  const open = (postings?.jobs ?? []).filter(
    (j) => j.closeDate >= isoDay(today) && !dismissed.has(String(j.id)) && !isInSheet(j, apps),
  );
  const closingBy = isoDay(new Date(today.getTime() + soonDays * DAY_MS));
  for (const job of open.filter((j) => j.closeDate <= closingBy)) {
    deadlines.push({ kind: "usajobs", date: job.closeDate, ...briefPosting(job) });
  }
  return {
    today: isoDay(today),
    interviewDays: INTERVIEW_DAYS,
    followUpDays: FOLLOW_UP_DAYS,
    interviews: sortedBy(interviews, "start"),
    deadlines: sortedBy(deadlines, "date"),
    followUps: followUps(apps, FOLLOW_UP_DAYS, today).map((a) => ({
      company: a.company, title: a.title, quietDays: a.quietDays, applied: isoDay(a.applied),
    })),
    newPostings: sortedBy(open.filter((j) => j.new).map(briefPosting), "closeDate"),
    postingsPulled: postings?.generated ?? null,
    counts: {
      applications: apps.length,
      awaiting: apps.filter((a) => !a.decided).length,
      inProcess: apps.filter((a) => a.stage === "In process").length,
    },
  };
}

// ---------- news topics ----------

export const TOPICS_TAB = "News topics";
export const TOPICS_HEADER = ["Topic", "Keywords", "Google News searches", "Keywords generated"];
/** The aggregator's original regions, used to start the tab. Keywords are "term=weight; …". */
export const STARTING_TOPICS = [
  ["Germany", "German*=3; Berlin=2; Bundestag=3; Bundeswehr=3; Bundesbank=3; Merz=3; Scholz=2; AfD=3; CDU=2; SPD=2; Greens=1; Pistorius=3; Deutschland=3; Bavaria*=2; Saxony=2; Thuringia=2", "", ""],
  ["Balkans", "Balkan*=3; Serb*=3; Belgrade=3; Vučić=3; Vucic=3; Kosovo*=3; Pristina=3; Bosnia*=3; Sarajevo=3; Republika Srpska=3; Dodik=3; Montenegr*=3; Podgorica=3; North Macedonia*=3; Skopje=3; Albania*=3; Tirana=3; Croatia*=2; Zagreb=2; Slovenia*=1; Western Balkans=3", "", ""],
  ["Russia", "Russia*=3; Kremlin=3; Moscow=3; Putin=3; Lavrov=3; Peskov=2; Medvedev=2; Duma=2; Rosneft=2; Gazprom=2; Belousov=2; Gerasimov=2; St. Petersburg=2", "", ""],
];

/** Topic rows from the tab's cells (header excluded), with their 1-based sheet row numbers. */
export function topicRows(cells) {
  return cells
    .map((r, i) => ({ row: i + 2, name: String(r[0] ?? "").trim(), keywords: String(r[1] ?? ""), searches: String(r[2] ?? ""), generated: String(r[3] ?? "") }))
    .filter((t) => t.name);
}

/** Why a new topic name can't be added, or "" if it can. */
export function topicProblem(name, topics) {
  const clean = name.trim();
  if (!clean) return "Type a topic first.";
  if (clean.length > 80) return "Keep topics under 80 characters.";
  if (/[;=]/.test(clean)) return "Topics can't contain ; or =.";
  if (topics.some((t) => t.name.toLowerCase() === clean.toLowerCase())) return `“${clean}” is already a topic.`;
  return "";
}

const httpsOrEmpty = (url) => (typeof url === "string" && url.startsWith("https://") ? url : "");
const text = (value) => (typeof value === "string" ? value : "");
const texts = (value) => (Array.isArray(value) ? value.filter((v) => typeof v === "string") : []);
const PNG_DATA = /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/;

/**
 * The daily run's news file (news.json in Drive), cleaned for display: links only if https,
 * charts only if PNG data URIs. Returns null if it isn't a news file.
 */
export function newsView(data) {
  if (!data || !/^\d{4}-\d{2}-\d{2}$/.test(text(data.day)) || !Array.isArray(data.sections)) return null;
  const article = (a) => ({
    title: text(a?.title), url: httpsOrEmpty(a?.url), paragraph: text(a?.paragraph), source: text(a?.source),
    focus: texts(a?.focus), fromFeedSummary: a?.fromFeedSummary === true,
  });
  const dataset = (d) => ({
    title: text(d?.title), url: httpsOrEmpty(d?.url), publisher: text(d?.publisher), source: text(d?.source),
    topics: texts(d?.topics), focus: texts(d?.focus),
    chart: PNG_DATA.test(text(d?.chart)) ? d.chart : "", chartCaption: text(d?.chartCaption),
  });
  const bill = (b) => ({
    label: text(b?.label), title: text(b?.title), url: httpsOrEmpty(b?.url), action: text(b?.action),
    actionDate: /^\d{4}-\d{2}-\d{2}$/.test(text(b?.actionDate)) ? b.actionDate : "", topics: texts(b?.topics),
  });
  const bills = (list) => (Array.isArray(list) ? list.map(bill).filter((b) => b.label && b.title) : []);
  return {
    day: data.day,
    bills: { updated: bills(data.bills?.updated), new: bills(data.bills?.new) },
    sections: data.sections.map((s) => ({
      topic: text(s?.topic), articles: (Array.isArray(s?.articles) ? s.articles : []).map(article).filter((a) => a.title),
    })),
    datasets: (Array.isArray(data.datasets) ? data.datasets : []).map(dataset).filter((d) => d.title),
    failures: texts(data.failures),
  };
}

export const BILLS_TAB = "Bills";
export const BILLS_HEADER = ["Congress", "Type", "Number", "Title", "Topics", "Latest action", "Action date", "Following", "Added"];
// Congress.gov bill types: the API's code, how bills are cited, and the congress.gov URL segment.
const BILL_TYPES = {
  HR: ["H.R.", "house-bill"], S: ["S.", "senate-bill"],
  HJRES: ["H.J.Res.", "house-joint-resolution"], SJRES: ["S.J.Res.", "senate-joint-resolution"],
  HCONRES: ["H.Con.Res.", "house-concurrent-resolution"], SCONRES: ["S.Con.Res.", "senate-concurrent-resolution"],
  HRES: ["H.Res.", "house-resolution"], SRES: ["S.Res.", "senate-resolution"],
};

/** The Congress in session on a date; each starts January 3 of an odd year (the 119th in 2025). */
export function currentCongress(date) {
  const year = date.getFullYear();
  const beforeStart = year % 2 === 1 && date.getMonth() === 0 && date.getDate() < 3;
  return Math.floor((year - (beforeStart ? 1 : 0) - 1789) / 2) + 1;
}

/** Read "S. 1234", "HR 815" or "h.j.res.5" as a bill in the current Congress; null if it isn't one. */
export function parseBill(input, today) {
  const m = /^\s*([a-z.\s]+?)\s*(\d{1,5})\s*$/i.exec(input);
  const type = m?.[1].replace(/[.\s]/g, "").toUpperCase();
  if (!m || !BILL_TYPES[type]) return null;
  return { congress: currentCongress(today), type, number: String(Number(m[2])) };
}

export const billLabel = (bill) => `${BILL_TYPES[bill.type]?.[0] ?? bill.type} ${bill.number}`;

const ordinal = (n) => {
  const teen = n % 100 >= 11 && n % 100 <= 13;
  return `${n}${teen ? "th" : ({ 1: "st", 2: "nd", 3: "rd" })[n % 10] ?? "th"}`;
};

/** The bill's page on congress.gov, or "" if the type is unknown. */
export function billUrl(bill) {
  const segment = BILL_TYPES[bill.type]?.[1];
  return segment ? `https://www.congress.gov/bill/${ordinal(Number(bill.congress))}-congress/${segment}/${bill.number}` : "";
}

/** Rows of the Bills tab (from A2:I) with their 1-based sheet row; rows without a known bill are skipped. */
export function billRows(cells) {
  return cells
    .map((r, i) => {
      const [congress, type, number, title, topics, action, actionDate, following, added] = BILLS_HEADER.map((_, c) => String(r[c] ?? "").trim());
      return { row: i + 2, congress, type: type.toUpperCase(), number, title, topics, action, actionDate, following: following.toLowerCase() !== "no", added };
    })
    .filter((b) => /^\d+$/.test(b.congress) && BILL_TYPES[b.type] && /^\d+$/.test(b.number));
}

const sameBill = (a, b) => Number(a.congress) === Number(b.congress) && a.type === b.type && Number(a.number) === Number(b.number);
export const findBill = (rows, bill) => rows.find((r) => sameBill(r, bill));
