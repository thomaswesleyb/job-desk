import { CLIENT_ID, NEWS_FILE_ID, SHEET_ID, USAJOBS_FILE_ID } from "./config.js";
import {
  BILLS_HEADER, BILLS_TAB, GOV, NOT_RELEVANT_HEADER, NOT_RELEVANT_REASONS, NOT_RELEVANT_TAB, NO_REASON, RESEARCH, STARTING_TOPICS, TECH,
  TOPICS_HEADER, TOPICS_TAB, TRACKS, appliedRow, followUps, isInSheet, isJobEvent, isPostingsFile, likelyApplications,
  billLabel, billRows, billUrl, findBill, missingColumns, newestPostings, newsView, parseBill, notRelevantRow, rate, toApps, topicProblem, topicRows,
} from "./data.js";
import * as google from "./google.js";

const SHEET_POLL_MS = 60_000;
const CAL_POLL_MS = 10 * 60_000;
const DAY_MS = 864e5;
const TRACK_CLASS = { [TECH]: "tech", [RESEARCH]: "research", [GOV]: "gov" };
const TRACK_VAR = { [TECH]: "--tech", [RESEARCH]: "--research", [GOV]: "--gov" };

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const today = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
const fmtDate = (d) => (d ? d.toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "");
const pct = (x) => `${Math.round(x * 100)}%`;
const msg = (el, text) => { $(el).innerHTML = text ? `<div class="msg">${esc(text)}</div>` : ""; };
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* storage is optional */ } },
};

const state = {
  apps: [], sheetName: "", modified: "", events: null, tasks: [], stateLoaded: false, usajobs: null, usajobsError: "",
  canFetch: false, tabs: null, dismissed: new Set(), justApplied: new Set(), busy: new Set(), askingCoverLetter: null,
  matchedPostings: new Set(), matchPrompt: null, topics: null, topicsTabId: null, topicsBusy: false,
  news: null, bills: null, billsBusy: false,
};
let saveChain = Promise.resolve();

// ---------- colours for Plotly (it can't read CSS light-dark()) ----------
const probe = document.createElement("span");
probe.hidden = true;
document.body.append(probe);
const css = (v) => { probe.style.color = `var(${v})`; return getComputedStyle(probe).color; };

// ---------- rendering ----------
function renderHeader() {
  if (!state.modified) {
    $("lede").textContent = "Sign in with Google to read your job search sheet.";
    $("kpis").innerHTML = "";
    return;
  }
  const { apps } = state;
  const r = rate(apps);
  const first = apps.map((a) => a.applied).filter(Boolean).toSorted((x, y) => x - y)[0];
  $("lede").textContent = apps.length
    ? `${apps.length} applications since ${fmtDate(first)}. ${r.n ? pct(r.hits / r.n) : "No"} of decided applications reached a first round.`
    : "No applications in the sheet yet.";
  const kpis = [[apps.length, "Applications"], [apps.filter((a) => a.interviewed).length, "Reached a 1st round"],
    [apps.filter((a) => a.stage === "Offer").length, "Offers"], [apps.filter((a) => !a.decided).length, "Awaiting a decision"]];
  $("kpis").innerHTML = kpis.map(([v, k]) => `<div class="kpi"><b>${v}</b><span>${k}</span></div>`).join("");
  const bad = apps.filter((a) => a.applied === undefined);
  msg("sheet-msg", bad.length ? `Couldn't read the date for ${bad.map((a) => `${a.company} (“${a.appliedRaw}”)`).join(", ")}. Use 2/8 or 8-Feb.` : "");
}

function renderFollow() {
  const due = followUps(state.apps, Number($("days").value), today());
  $("follow").innerHTML = due.length
    ? due.map((a) => `<li><span><span class="tag ${TRACK_CLASS[a.track]}"></span>${esc(a.company)}</span>
        <span class="when">${a.quietDays} days</span>
        <span class="meta">${esc(a.title)} · ${a.stage === "In process" ? "interviewed, no decision yet" : `applied ${fmtDate(a.applied)}`}</span></li>`).join("")
    : `<li class="empty">${state.apps.length ? "Nothing has been quiet that long." : "Sign in to see applications."}</li>`;
}

function renderBars() {
  const { apps } = state;
  const groups = [
    ...TRACKS.map((t) => ["Track", t, apps.filter((a) => a.track === t), `var(${TRACK_VAR[t]})`]),
    ["Fit with resume", "Russia, Europe or language role", apps.filter((a) => a.russia), "var(--ink)"],
    ["Fit with resume", "Other roles", apps.filter((a) => !a.russia), "var(--ink2)"],
    ["Cover letter", "With a cover letter", apps.filter((a) => a.coverLetter), "var(--ink)"],
    ["Cover letter", "Without one", apps.filter((a) => !a.coverLetter), "var(--ink2)"],
  ];
  $("bars").innerHTML = groups.map(([group, label, list, color]) => {
    const { hits, n } = rate(list);
    const r = n ? hits / n : 0;
    return `<div class="bar"><span><span class="g">${group}</span>${esc(label)} <span class="note">(${hits} of ${n})</span></span>
      <div class="track"><div class="fill" style="width:${(r * 100).toFixed(1)}%;background:${color}"></div></div>
      <span class="v">${n ? pct(r) : "—"}</span></div>`;
  }).join("");
}

function renderTable() {
  const q = $("filter").value.trim().toLowerCase();
  const rows = state.apps.toSorted((x, y) => (y.applied || 0) - (x.applied || 0))
    .filter((a) => !q || [a.company, a.title, a.stage, a.track].join(" ").toLowerCase().includes(q));
  $("table").innerHTML = `<thead><tr><th>Company</th><th>Title</th><th>Applied</th><th>Track</th><th>Outcome</th></tr></thead><tbody>${
    rows.map((a) => `<tr><td>${esc(a.company)}</td><td>${esc(a.title)}</td><td class="nowrap">${fmtDate(a.applied)}</td>
      <td><span class="tag ${TRACK_CLASS[a.track]}"></span>${esc(a.track)}</td><td>${esc(a.stage)}</td></tr>`).join("")}</tbody>`;
}

function eventWhen(e) {
  if (e.start?.dateTime) return new Date(e.start.dateTime).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return e.start?.date ? new Date(`${e.start.date}T00:00`).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }) : "";
}

function renderCalendar() {
  if (!state.events) { $("cal").innerHTML = `<li class="empty">Sign in to see your calendar.</li>`; return; }
  const companies = state.apps.map((a) => a.company);
  const job = state.events.filter((e) => isJobEvent(e, companies));
  $("cal").innerHTML = job.length
    ? job.map((e) => {
        const link = typeof e.htmlLink === "string" && e.htmlLink.startsWith("https://") ? e.htmlLink : "";
        const title = esc(e.summary || "(no title)");
        return `<li><span>${link ? `<a href="${esc(link)}" target="_blank" rel="noopener">${title}</a>` : title}</span><span></span>
          <span class="meta">${esc(eventWhen(e))}${e.location ? ` · ${esc(e.location)}` : ""}</span></li>`;
      }).join("")
    : `<li class="empty">No interviews or deadlines in the next 30 days (${state.events.length} other events). An event counts if it mentions an interview, assessment or deadline, or a company from your sheet.</li>`;
}

function renderTasks() {
  const t = today();
  const sorted = state.tasks.toSorted((a, b) => (a.done - b.done) || (a.due || "9999").localeCompare(b.due || "9999") || a.created - b.created);
  $("add").hidden = !state.stateLoaded;
  $("tasks").innerHTML = !state.stateLoaded ? `<li class="empty">Sign in to see your tasks.</li>`
    : sorted.length ? sorted.map((k) => {
        const due = k.due ? new Date(`${k.due}T00:00`) : null;
        const late = due && !k.done && due < t;
        return `<li class="task${k.done ? " done" : ""}"><input type="checkbox" data-id="${esc(k.id)}" ${k.done ? "checked" : ""} aria-label="Done">
          <span class="t">${esc(k.text)}${due ? `<span class="note due-line${late ? " late" : ""}">${late ? "Overdue · " : "Due "}${fmtDate(due)}</span>` : ""}</span>
          <button class="del" type="button" data-del="${esc(k.id)}" aria-label="Delete task">✕</button></li>`;
      }).join("")
    : `<li class="empty">No tasks yet.</li>`;
}

const localDate = (iso) => new Date(`${iso}T00:00`);
const usajobsLink = (url) => (typeof url === "string" && url.startsWith("https://") ? url : "");

function usajobsStatus(data) {
  if (state.usajobsError) return state.usajobsError;
  const local = ["localhost", "127.0.0.1"].includes(location.hostname);
  const how = state.canFetch ? "Press “Fetch new postings”"
    : local ? "Run “npm run jobs”, then press Refresh now,"
      : "The daily update on GitHub may be failing. Check the Actions tab of the source repository, or run it there by hand,";
  if (!data && USAJOBS_FILE_ID && !google.isSignedIn()) return "Sign in to see federal postings.";
  if (!data) return `No USAJOBS results yet. ${how} to pull postings.`;
  const age = Math.round((today() - localDate(data.generated)) / DAY_MS);
  const staleAfter = local ? 3 : 1;
  return age > staleAfter ? `These postings were pulled ${age} days ago. ${how} for fresh ones.` : "";
}

function postingItem(job, soonDays) {
  const left = Math.round((localDate(job.closeDate) - today()) / DAY_MS);
  const link = usajobsLink(job.url);
  const title = link ? `<a href="${esc(link)}" target="_blank" rel="noopener">${esc(job.title)}</a>` : esc(job.title);
  const badges = [job.new ? "New" : "", job.track === "student" ? "Student path" : ""].filter(Boolean)
    .map((b) => `<span class="badge">${b}</span>`).join("");
  return `<li class="${left <= soonDays ? "soon" : ""}">
    <div class="closes"><b>${fmtDate(localDate(job.closeDate))}</b><span>${left === 0 ? "closes today" : `${left} days left`}</span></div>
    <div>${title}<span class="meta">${esc(job.organization)}</span>
      <span class="meta">${esc([job.grade, job.pay, job.location].filter(Boolean).join(" · "))}</span>
      <span class="meta">${badges}Match score ${esc(job.score)}</span></div>
    ${postingActions(job)}</li>`;
}

function matchPrompt(job, candidates, btn) {
  const rows = candidates.map((a) => `<li><span><b>${esc(a.company)}</b> — ${esc(a.title)}<span class="meta">${
    esc([a.applied ? `applied ${fmtDate(a.applied)}` : "", a.stage].filter(Boolean).join(" · "))}</span></span>
    <button class="small" type="button" data-act="same" data-job="${esc(job.id)}">Yes, this one</button></li>`).join("");
  return `<div class="prompt" role="group" aria-label="Possible match in your sheet">
    <p>${candidates.length > 1 ? "These rows in your sheet look" : "This row in your sheet looks"} like the same job. Did you already record it?</p>
    <ul class="list">${rows}</ul>
    <div class="acts">${btn("different", "No, add a new row")}${btn("cancel", "Cancel")}</div></div>`;
}

function postingActions(job) {
  if (!state.modified) return "";
  const id = esc(job.id);
  const btn = (act, label, extra = "") => `<button class="small" type="button" data-act="${act}" data-job="${id}"${extra}>${label}</button>`;
  if (state.busy.has(job.id)) return `<div class="acts"><span class="note">Working with your sheet…</span></div>`;
  if (state.matchPrompt?.jobId === job.id) return matchPrompt(job, state.matchPrompt.candidates, btn);
  if (state.askingCoverLetter === job.id) {
    return `<div class="acts"><span class="note">Sent a cover letter?</span>${btn("cl-yes", "Yes")}${btn("cl-no", "No")}${btn("cancel", "Cancel")}</div>`;
  }
  const tasked = state.tasks.some((t) => t.jobId === job.id);
  const task = !state.stateLoaded ? "" : tasked ? btn("task", "In tasks", " disabled") : btn("task", "Add to tasks");
  const remove = `<button class="x" type="button" data-act="delete" data-job="${id}" aria-label="Delete posting" title="Delete (recorded as “${NO_REASON}”)">✕</button>`;
  const reasons = NOT_RELEVANT_REASONS
    .map((r) => `<button type="button" role="menuitem" data-act="reason" data-reason="${esc(r)}" data-job="${id}">${esc(r)}</button>`).join("");
  const menu = `<details class="menu"><summary>Not relevant ▾</summary><div class="menu-list" role="menu">${reasons}
    <button type="button" role="menuitem" data-act="other" data-job="${id}">Other…</button></div></details>`;
  return `<div class="acts">${btn("applied", "Applied")}${menu}${task}${remove}</div>`;
}

function renderUsajobs() {
  const data = state.usajobs;
  msg("usa-msg", usajobsStatus(data));
  if (!data) { $("usa").innerHTML = ""; return; }
  const track = $("usa-track").value;
  const handled = (j) => state.dismissed.has(j.id) || state.justApplied.has(j.id) || state.matchedPostings.has(j.id)
    || isInSheet(j, state.apps);
  const open = data.jobs.filter((j) => localDate(j.closeDate) >= today());
  const jobs = open
    .filter((j) => (track === "all" || j.track === track) && !handled(j))
    .toSorted((a, b) => a.closeDate.localeCompare(b.closeDate) || b.score - a.score);
  const hidden = open.filter(handled).length;
  $("usa-note").textContent = `${jobs.length} USAJOBS matches from job-puller, pulled ${fmtDate(localDate(data.generated))}`
    + `${hidden ? ` (${hidden} applied or marked not relevant are hidden)` : ""}. Red: closes within ${data.closingSoonDays} days.`;
  $("usa").innerHTML = jobs.length ? jobs.map((j) => postingItem(j, data.closingSoonDays)).join("")
    : `<li class="empty">No open matches on this hiring path.</li>`;
}

// ---------- charts ----------
function chartLayout(extra) {
  const ink2 = css("--ink2");
  const rule = css("--rule");
  return {
    paper_bgcolor: "rgba(0,0,0,0)", plot_bgcolor: "rgba(0,0,0,0)", showlegend: false,
    font: { family: "Libre Franklin, system-ui, sans-serif", color: ink2, size: 13 },
    margin: { l: 48, r: 16, t: 16, b: 40 }, hoverlabel: { bgcolor: css("--card"), font: { color: css("--ink") } },
    xaxis: { showgrid: false, linecolor: rule, tickformat: "%b", dtick: "M1" },
    yaxis: { gridcolor: rule, zeroline: false }, ...extra,
  };
}
const plotConfig = { displayModeBar: false, responsive: true };

const countStage = (list, stage) => list.filter((a) => a.stage === stage).length;
const monthKey = (d) => `${d.getFullYear()}-${d.getMonth()}`;

function drawSankey(apps) {
  const flows = [];
  const add = (from, to, n) => { if (n) flows.push([from, to, n]); };
  for (const t of TRACKS) {
    const sub = apps.filter((a) => a.track === t);
    add("Applied", t, sub.length);
    add(t, "No interview", countStage(sub, "No interview"));
    add(t, "Pending", countStage(sub, "Pending"));
    add(t, "1st round", sub.filter((a) => a.interviewed).length);
  }
  const interviewed = apps.filter((a) => a.interviewed);
  const second = countStage(interviewed, "Ended after 2nd round");
  add("1st round", "2nd round", second);
  for (const s of ["Ended after 1st round", "In process", "Offer"]) add("1st round", s, countStage(interviewed, s));
  add("2nd round", "Ended after 2nd round", second);
  const names = [...new Set(flows.flatMap(([a, b]) => [a, b]))];
  const sum = (pick, n) => flows.filter((f) => f[pick] === n).reduce((s, f) => s + f[2], 0);
  const color = (n) => (TRACK_VAR[n] ? css(TRACK_VAR[n]) : n === "Offer" ? css("--good")
    : n === "1st round" || n === "2nd round" ? css("--accent") : n === "Applied" ? css("--ink") : css("--muted"));
  window.Plotly.react("sankey", [{
    type: "sankey", arrangement: "snap",
    node: { label: names.map((n) => `${n} (${sum(1, n) || sum(0, n)})`), color: names.map(color), pad: 16, thickness: 14,
      line: { width: 0 }, hovertemplate: "%{label}<extra></extra>" },
    link: { source: flows.map((f) => names.indexOf(f[0])), target: flows.map((f) => names.indexOf(f[1])), value: flows.map((f) => f[2]),
      color: "rgba(140,120,115,0.28)", hovertemplate: "%{source.label} → %{target.label}: %{value}<extra></extra>" },
  }], chartLayout({ margin: { l: 8, r: 8, t: 8, b: 8 }, font: { family: "Libre Franklin, system-ui, sans-serif", color: css("--ink"), size: 13 } }), plotConfig);
}

function drawMix(apps) {
  const dated = apps.filter((a) => a.applied);
  if (!dated.length) return;
  const times = dated.map((a) => a.applied.getTime());
  const first = new Date(Math.min(...times));
  const last = new Date(Math.max(...times));
  const span = (last.getFullYear() - first.getFullYear()) * 12 + last.getMonth() - first.getMonth();
  const months = Array.from({ length: span + 1 }, (_, i) => new Date(first.getFullYear(), first.getMonth() + i, 1));
  const traces = TRACKS.map((t) => ({
    type: "bar", name: t, x: months,
    y: months.map((m) => dated.filter((a) => a.track === t && monthKey(a.applied) === monthKey(m)).length),
    marker: { color: css(TRACK_VAR[t]), line: { color: css("--bg"), width: 2 } },
    hovertemplate: `${t}<br>%{x|%b %Y}: %{y}<extra></extra>`,
  }));
  window.Plotly.react("mix", traces, chartLayout({
    barmode: "stack", bargap: 0.25, showlegend: true, margin: { l: 40, r: 8, t: 40, b: 36 },
    legend: { orientation: "h", y: 1.12, x: 0, font: { color: css("--ink") } },
  }), plotConfig);
}

function drawRate(apps) {
  const decided = apps.filter((a) => a.decided && a.applied).toSorted((x, y) => x.applied - y.applied);
  if (!decided.length) return;
  let hits = 0;
  const y = decided.map((a, i) => { hits += a.interviewed ? 1 : 0; return hits / (i + 1); });
  window.Plotly.react("rate", [{
    type: "scatter", mode: "lines", x: decided.map((a) => a.applied), y,
    line: { color: css("--accent"), width: 2, shape: "hv" },
    customdata: decided.map((a) => `${a.company} — ${a.title}`.replace(/[<>&]/g, "")),
    hovertemplate: "%{x|%b %d} · %{customdata}<br>Running interview rate: %{y:.0%}<extra></extra>",
  }], chartLayout({ yaxis: { tickformat: ".0%", range: [0, Math.min(1, Math.max(...y) + 0.1)], gridcolor: css("--rule"), zeroline: false } }), plotConfig);
}

function drawCharts() {
  if (!window.Plotly || !state.apps.length) return;
  drawSankey(state.apps);
  drawMix(state.apps);
  drawRate(state.apps);
}

function renderAll() {
  renderHeader(); renderFollow(); renderBars(); renderTable(); renderCalendar(); renderTasks(); renderUsajobs(); drawCharts();
}

// ---------- data loading ----------
function setSignedIn(on, note) {
  $("signin").hidden = on;
  $("refresh").hidden = !on;
  $("signout").hidden = !on;
  if (!on) $("src").innerHTML = `<span class="dot"></span>${esc(note || "Not signed in")}`;
}

function handleError(err, where) {
  if (err instanceof google.GoogleError && err.needsSignIn) { setSignedIn(false, "Session expired. Sign in again."); return; }
  msg(where, err.message);
}

async function loadSheet(force) {
  try {
    const meta = await google.sheetMeta(SHEET_ID);
    if (force || meta.modifiedTime !== state.modified) {
      state.apps = toApps(await google.sheetCsv(SHEET_ID), today());
      state.sheetName = meta.name;
      state.modified = meta.modifiedTime;
      msg("sheet-msg", "");
      renderAll();
    }
    const edited = new Date(meta.modifiedTime).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    $("src").innerHTML = `<span class="dot live"></span>Live from “${esc(state.sheetName)}” · sheet last edited ${esc(edited)}`;
  } catch (err) {
    handleError(err, "sheet-msg");
  }
}

async function loadCalendar() {
  try {
    const now = new Date();
    state.events = await google.events(now, new Date(now.getTime() + 30 * DAY_MS));
    msg("cal-msg", "");
  } catch (err) {
    handleError(err, "cal-msg");
  }
  renderCalendar();
}

async function loadAppState() {
  try {
    const saved = await google.loadAppState();
    state.tasks = saved.tasks;
    state.matchedPostings = new Set(saved.matchedPostings);
    state.stateLoaded = true;
    msg("task-msg", "");
  } catch (err) {
    handleError(err, "task-msg");
  }
  renderTasks();
}

function persistState() {
  const snapshot = { tasks: state.tasks.map((t) => ({ ...t })), matchedPostings: [...state.matchedPostings] };
  saveChain = saveChain.then(() => google.saveAppState(snapshot))
    .then(() => msg("task-msg", ""))
    .catch((err) => handleError(err, "task-msg"));
}

// A local site/usajobs.json exists only when job-puller ran on this machine; the hosted site has none.
async function readLocalPostings() {
  const res = await fetch("usajobs.json", { cache: "no-store" });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Couldn't load usajobs.json (HTTP ${res.status}).`);
  const data = await res.json().catch(() => { throw new Error("usajobs.json isn't valid JSON. Run “npm run jobs” again."); });
  if (!isPostingsFile(data)) throw new Error("usajobs.json isn't in the format job-puller writes. Run “npm run jobs” again.");
  return data;
}

async function readDrivePostings() {
  if (!USAJOBS_FILE_ID || !google.isSignedIn()) return null;
  const data = await google.driveJson(USAJOBS_FILE_ID);
  if (!isPostingsFile(data)) throw new Error("The postings file in Drive isn't in the format job-puller writes. Re-run the daily workflow.");
  return data;
}

async function loadUsajobs() {
  const results = await Promise.allSettled([readLocalPostings(), readDrivePostings()]);
  state.usajobs = newestPostings(results.map((r) => (r.status === "fulfilled" ? r.value : null)));
  state.usajobsError = results.filter((r) => r.status === "rejected").map((r) => r.reason.message).join(" ");
  renderUsajobs();
}

// The fetch button needs the local server (`npm run serve`); a plain static host has no /api/jobs.
async function detectFetch() {
  try {
    const res = await fetch("api/jobs", { cache: "no-store" });
    state.canFetch = res.ok && typeof (await res.json()).running === "boolean";
  } catch {
    state.canFetch = false;
  }
  $("usa-fetch").hidden = !state.canFetch;
  renderUsajobs();
}

async function fetchPostings() {
  const button = $("usa-fetch");
  button.disabled = true;
  button.textContent = "Fetching…";
  msg("usa-msg", "Asking USAJOBS for new postings. This can take a minute.");
  try {
    // Under the page's no-referrer policy the Fetch spec sends "Origin: null" on a POST, which the
    // server refuses. Some browsers do this, so set the policy for this request explicitly.
    const res = await fetch("api/jobs", { method: "POST", referrerPolicy: "same-origin" });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `The local server returned ${res.status}.`);
    await loadUsajobs();
  } catch (err) {
    msg("usa-msg", err instanceof TypeError ? "Lost the local server. Is “npm run serve” still running?" : err.message);
  } finally {
    button.disabled = false;
    button.textContent = "Fetch new postings";
  }
}

async function loadDismissed() {
  try {
    state.tabs = await google.sheetTabs(SHEET_ID);
    const exists = state.tabs.some((t) => t.title === NOT_RELEVANT_TAB);
    const rows = exists ? await google.readCells(SHEET_ID, NOT_RELEVANT_TAB, "A2:A") : [];
    state.dismissed = new Set(rows.map((r) => String(r[0] ?? "")));
    msg("usa-action-msg", "");
  } catch (err) {
    handleError(err, "usa-action-msg");
  }
  renderUsajobs();
}

function closeTaskFor(job, how) {
  const open = state.tasks.find((t) => t.jobId === job.id && !t.done);
  if (!open) return;
  if (how === "done") open.done = true;
  else state.tasks = state.tasks.filter((t) => t !== open);
  renderTasks();
}

async function withPostingWrite(job, write) {
  state.busy.add(job.id);
  state.askingCoverLetter = null;
  renderUsajobs();
  try {
    await write();
    msg("usa-action-msg", "");
  } catch (err) {
    handleError(err, "usa-action-msg");
  }
  state.busy.delete(job.id);
  renderUsajobs();
}

function markApplied(job, coverLetter) {
  return withPostingWrite(job, async () => {
    state.tabs = await google.sheetTabs(SHEET_ID);
    const main = state.tabs[0]?.title;
    if (!main) throw new Error("The spreadsheet has no tabs.");
    const [header = []] = await google.readCells(SHEET_ID, main, "1:1");
    if (!header.includes("Company") || !header.includes("Title")) {
      throw new Error(`The first tab, “${main}”, needs a header row with Company and Title columns.`);
    }
    await google.appendRow(SHEET_ID, main, appliedRow(header, job, coverLetter, today()), "USER_ENTERED");
    state.justApplied.add(job.id);
    closeTaskFor(job, "done");
    persistState();
    await loadSheet(true);
  });
}

/** The Not relevant tab's header row, creating the tab or adding missing columns as needed. */
async function notRelevantHeader() {
  state.tabs = await google.sheetTabs(SHEET_ID);
  if (!state.tabs.some((t) => t.title === NOT_RELEVANT_TAB)) {
    await google.addTab(SHEET_ID, NOT_RELEVANT_TAB);
    await google.writeCells(SHEET_ID, NOT_RELEVANT_TAB, "A1", [NOT_RELEVANT_HEADER]);
    return NOT_RELEVANT_HEADER;
  }
  const [header = []] = await google.readCells(SHEET_ID, NOT_RELEVANT_TAB, "1:1");
  const missing = missingColumns(header);
  if (!missing.length) return header;
  const full = [...header, ...missing];
  await google.writeCells(SHEET_ID, NOT_RELEVANT_TAB, "A1", [full]);
  return full;
}

function dismissPosting(job, reason) {
  return withPostingWrite(job, async () => {
    const header = await notRelevantHeader();
    await google.appendRow(SHEET_ID, NOT_RELEVANT_TAB, notRelevantRow(header, job, reason, today()), "RAW");
    state.dismissed.add(job.id);
    closeTaskFor(job, "remove");
    persistState();
  });
}

let sheetTimer = null;
let calTimer = null;
function startPolling() {
  clearInterval(sheetTimer);
  clearInterval(calTimer);
  sheetTimer = setInterval(() => { if (!document.hidden && google.isSignedIn()) loadSheet(false); }, SHEET_POLL_MS);
  calTimer = setInterval(() => { if (!document.hidden && google.isSignedIn()) loadCalendar(); }, CAL_POLL_MS);
}

async function signIn() {
  try {
    await google.signIn();
  } catch (err) {
    setSignedIn(false, err.message);
    return;
  }
  setSignedIn(true);
  $("src").innerHTML = `<span class="dot"></span>Reading your sheet…`;
  renderTopics();
  await Promise.all([
    loadSheet(true), loadCalendar(), loadAppState(), loadDismissed(), loadUsajobs(), onNews() ? loadTopics() : null, onNews() ? loadNews() : null, onNews() ? loadBills() : null,
  ]);
  startPolling();
}

// ---------- news topics ----------
const onNews = () => location.hash === "#news";

function topicItem(t) {
  const terms = t.keywords.split(";").map((k) => k.split("=")[0].trim()).filter(Boolean);
  const detail = terms.length
    ? `<span class="kw">${esc(terms.join(", "))}</span>${t.searches ? `<span class="kw">Google News: ${esc(t.searches)}</span>` : ""}`
    : `<span class="pending">Claude will suggest keywords at the next daily run.</span>`;
  const regen = terms.length
    ? `<button class="small" type="button" data-act="regen" data-name="${esc(t.name)}">Regenerate</button>` : "";
  return `<li><div><span class="name">${esc(t.name)}</span><div class="meta">${detail}</div></div>
    <div class="acts">${regen}<button class="x" type="button" data-act="remove" data-name="${esc(t.name)}"
      aria-label="Remove ${esc(t.name)}" title="Remove">×</button></div></li>`;
}

function renderTopics() {
  const disabled = !google.isSignedIn() || state.topicsBusy;
  $("topic-name").disabled = disabled;
  $("topic-add").querySelector("button").disabled = disabled;
  if (!google.isSignedIn()) { $("topics").innerHTML = `<li class="empty">Sign in to see and change your topics.</li>`; return; }
  if (!state.topics) { $("topics").innerHTML = `<li class="empty">Reading the News topics tab…</li>`; return; }
  $("topics").innerHTML = state.topics.length
    ? state.topics.map(topicItem).join("")
    : `<li class="empty">No topics yet. The daily email will skip the news until you add one.</li>`;
  for (const b of $("topics").querySelectorAll("button")) b.disabled = state.topicsBusy;
}

/** The News topics tab's numeric ID, creating the tab with the starting topics the first time. */
async function topicsTabId() {
  state.tabs = await google.sheetTabs(SHEET_ID);
  let tab = state.tabs.find((t) => t.title === TOPICS_TAB);
  if (!tab) {
    await google.addTab(SHEET_ID, TOPICS_TAB);
    await google.writeCells(SHEET_ID, TOPICS_TAB, "A1", [TOPICS_HEADER, ...STARTING_TOPICS]);
    state.tabs = await google.sheetTabs(SHEET_ID);
    tab = state.tabs.find((t) => t.title === TOPICS_TAB);
    if (!tab) throw new Error(`Created the “${TOPICS_TAB}” tab but can't find it. Refresh the page.`);
  }
  return tab.sheetId;
}

async function readTopics() {
  state.topicsTabId = await topicsTabId();
  state.topics = topicRows(await google.readCells(SHEET_ID, TOPICS_TAB, "A2:D"));
}

async function withTopics(change) {
  state.topicsBusy = true;
  renderTopics();
  try {
    await change();
    msg("topic-msg", "");
  } catch (err) {
    handleError(err, "topic-msg");
  }
  state.topicsBusy = false;
  renderTopics();
}

const loadTopics = () => withTopics(readTopics);

/** Re-read the tab and find the topic again: rows shift if the sheet changed since it was shown. */
async function currentRow(name) {
  await readTopics();
  const topic = state.topics.find((t) => t.name === name);
  if (!topic) throw new Error(`“${name}” is no longer in the sheet; the list now shows what's there.`);
  return topic.row;
}

function addTopic(name) {
  return withTopics(async () => {
    await readTopics();
    const problem = topicProblem(name, state.topics);
    if (problem) throw new Error(problem);
    await google.appendRow(SHEET_ID, TOPICS_TAB, [name.trim(), "", "", ""], "RAW");
    $("topic-name").value = "";
    await readTopics();
  });
}

const TOPIC_ACTIONS = {
  remove: (name) => withTopics(async () => {
    await google.deleteRow(SHEET_ID, state.topicsTabId, await currentRow(name));
    await readTopics();
  }),
  regen: (name) => withTopics(async () => {
    await google.writeCells(SHEET_ID, TOPICS_TAB, `B${await currentRow(name)}`, [["", "", ""]]);
    await readTopics();
  }),
};

// ---------- congress tracker ----------
const isoToday = () => { const d = today(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const billKey = (b) => `${b.congress}-${b.type}-${b.number}`;

function billItem(b) {
  const title = b.title ? esc(b.title) : `<span class="pending">Title and status arrive with the next daily run.</span>`;
  const action = b.action ? `<span class="kw">${esc(b.actionDate)}: ${esc(b.action)}</span>` : "";
  const topics = b.topics ? `<span class="kw">${esc(b.topics)}</span>` : "";
  return `<li><div><span class="name">${link(billUrl(b), esc(billLabel(b)))}</span> ${title}<div class="meta">${action}${topics}</div></div>
    <div class="acts"><button class="x" type="button" data-act="unfollow" data-bill="${esc(billKey(b))}"
      aria-label="Stop following ${esc(billLabel(b))}" title="Stop following">×</button></div></li>`;
}

function renderBills() {
  const disabled = !google.isSignedIn() || state.billsBusy;
  $("bill-number").disabled = disabled;
  $("bill-add").querySelector("button").disabled = disabled;
  if (!google.isSignedIn()) { $("bills").innerHTML = `<li class="empty">Sign in to see the bills you follow.</li>`; return; }
  if (!state.bills) { $("bills").innerHTML = `<li class="empty">Reading the Bills tab…</li>`; return; }
  const followed = state.bills.filter((b) => b.following);
  $("bills").innerHTML = followed.length
    ? followed.map(billItem).join("")
    : `<li class="empty">No bills yet. Matching bills are added by the daily run, or follow one above.</li>`;
  for (const b of $("bills").querySelectorAll("button")) b.disabled = state.billsBusy;
}

async function readBills() {
  state.tabs = await google.sheetTabs(SHEET_ID);
  const exists = state.tabs.some((t) => t.title === BILLS_TAB);
  state.bills = exists ? billRows(await google.readCells(SHEET_ID, BILLS_TAB, "A2:I")) : [];
  return exists;
}

async function withBills(change) {
  state.billsBusy = true;
  renderBills();
  try {
    await change();
    msg("bill-msg", "");
  } catch (err) {
    handleError(err, "bill-msg");
  }
  state.billsBusy = false;
  renderBills();
}

const loadBills = () => withBills(readBills);

function followBill(text) {
  return withBills(async () => {
    const bill = parseBill(text, today());
    if (!bill) throw new Error("Type a bill number like S. 1234, H.R. 815 or H.J.Res. 5.");
    const exists = await readBills();
    const row = findBill(state.bills, bill);
    if (row?.following) throw new Error(`You already follow ${billLabel(bill)}.`);
    if (row) {
      await google.writeCells(SHEET_ID, BILLS_TAB, `H${row.row}`, [["Yes"]]);
    } else {
      if (!exists) {
        await google.addTab(SHEET_ID, BILLS_TAB);
        await google.writeCells(SHEET_ID, BILLS_TAB, "A1", [BILLS_HEADER]);
      }
      await google.appendRow(SHEET_ID, BILLS_TAB, [String(bill.congress), bill.type, bill.number, "", "", "", "", "Yes", isoToday()], "RAW");
    }
    $("bill-number").value = "";
    await readBills();
  });
}

function unfollowBill(key) {
  return withBills(async () => {
    await readBills();
    const row = state.bills.find((b) => billKey(b) === key);
    if (!row) throw new Error("That bill is no longer in the sheet; the list now shows what's there.");
    await google.writeCells(SHEET_ID, BILLS_TAB, `H${row.row}`, [["No"]]);
    await readBills();
  });
}

// ---------- today's news ----------
const tags = (items) => items.map((t) => ` · ${esc(t)}`).join("");
const link = (url, label) => (url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${label}</a>` : label);

function articleItem(a) {
  return `<li><div><span class="kicker">${esc(a.source)}${tags(a.focus)}</span>
    <span class="headline">${link(a.url, esc(a.title))}</span>
    <p>${esc(a.paragraph)}${a.fromFeedSummary ? ` <span class="note">(summary from feed)</span>` : ""}</p></div></li>`;
}

function datasetItem(d) {
  const chart = d.chart
    ? `<img src="${esc(d.chart)}" alt="Preliminary chart. ${esc(d.chartCaption)}"><span class="note">Preliminary chart, built automatically: ${esc(d.chartCaption)}</span>`
    : `<span class="note">No chart: no downloadable table that could be plotted.</span>`;
  return `<li><div><span class="kicker">${esc(d.publisher)} via ${esc(d.source)}${tags(d.topics)}${tags(d.focus)}</span>
    <span class="headline">${link(d.url, esc(d.title))}</span><div class="chart">${chart}</div></div></li>`;
}

function newsBillItem(b) {
  const meta = [b.actionDate && b.action ? `${b.actionDate}: ${b.action}` : b.action, b.topics.join(", ")].filter(Boolean);
  return `<li><div><span class="kicker">${esc(b.label)}</span><span class="headline">${link(b.url, esc(b.title))}</span>
    <p>${esc(meta.join(" · "))}</p></div></li>`;
}

const newsBillList = (title, list) =>
  (list.length ? `<p class="note">${title}</p><ul class="list articles">${list.map(newsBillItem).join("")}</ul>` : "");

function newsBills(bills) {
  if (!bills.updated.length && !bills.new.length) return "";
  return `<h3>Congress</h3>${newsBillList("Bills you follow, with new actions", bills.updated)}${newsBillList("New bills on your topics, now followed", bills.new)}`;
}

function renderNews() {
  $("news-today").hidden = !NEWS_FILE_ID || !google.isSignedIn();
  const view = state.news;
  if (!view) { $("news").innerHTML = ""; return; }
  const day = new Date(`${view.day}T12:00`).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
  $("news-title").textContent = `News for ${day}`;
  const sections = view.sections.map((s) => `<h3>${esc(s.topic)}</h3>
    <ul class="list articles">${s.articles.map(articleItem).join("") || `<li class="empty">Nothing relevant today.</li>`}</ul>`);
  const datasets = `<h3>New datasets</h3><ul class="list articles">${view.datasets.map(datasetItem).join("")
    || `<li class="empty">No relevant datasets were released today.</li>`}</ul>`;
  const failures = view.failures.length
    ? `<details><summary>Problems in that run (${view.failures.length})</summary><ul class="note">${view.failures.map((f) => `<li>${esc(f)}</li>`).join("")}</ul></details>` : "";
  $("news").innerHTML = (sections.join("") || `<p class="empty">No topics were ready for that run.</p>`) + newsBills(view.bills) + datasets + failures;
}

async function loadNews() {
  if (!NEWS_FILE_ID || !google.isSignedIn()) return;
  try {
    const view = newsView(await google.driveJson(NEWS_FILE_ID));
    if (!view) {
      state.news = null;
      msg("news-msg", "No news yet: it appears here after the next daily run.");
    } else {
      state.news = view;
      msg("news-msg", "");
    }
  } catch (err) {
    handleError(err, "news-msg");
  }
  renderNews();
}

function showView() {
  const news = onNews();
  $("view-dashboard").hidden = news;
  $("view-news").hidden = !news;
  $("kpis").hidden = news;
  for (const [id, current] of [["tab-dashboard", !news], ["tab-news", news]]) {
    if (current) $(id).setAttribute("aria-current", "page");
    else $(id).removeAttribute("aria-current");
  }
  renderTopics();
  renderNews();
  renderBills();
  if (news && google.isSignedIn() && !state.topics && !state.topicsBusy) loadTopics();
  if (news && google.isSignedIn() && !state.bills && !state.billsBusy) loadBills();
  if (news && google.isSignedIn() && !state.news) loadNews();
  if (!news) drawCharts();
}

// ---------- events ----------
$("signin").addEventListener("click", signIn);
$("signout").addEventListener("click", () => {
  google.signOut();
  Object.assign(state, {
    apps: [], events: null, tasks: [], stateLoaded: false, modified: "", tabs: null, dismissed: new Set(),
    justApplied: new Set(), askingCoverLetter: null, matchedPostings: new Set(), matchPrompt: null, topics: null,
    topicsTabId: null, news: null, bills: null,
  });
  clearInterval(sheetTimer);
  clearInterval(calTimer);
  setSignedIn(false);
  renderAll();
  renderTopics();
  renderNews();
  renderBills();
  loadUsajobs();
  for (const id of ["sankey", "mix", "rate"]) window.Plotly?.purge(id);
});
$("refresh").addEventListener("click", () => {
  loadSheet(true); loadCalendar(); loadUsajobs();
  if (onNews()) { loadTopics(); loadNews(); loadBills(); }
});
window.addEventListener("hashchange", showView);
$("topic-add").addEventListener("submit", (ev) => {
  ev.preventDefault();
  if (!state.topicsBusy) addTopic($("topic-name").value);
});
$("bill-add").addEventListener("submit", (ev) => {
  ev.preventDefault();
  if (!state.billsBusy) followBill($("bill-number").value);
});
$("bills").addEventListener("click", (ev) => {
  const button = ev.target.closest("button[data-act=unfollow]");
  if (button && !state.billsBusy) unfollowBill(button.dataset.bill);
});
$("topics").addEventListener("click", (ev) => {
  const button = ev.target.closest("button[data-act]");
  if (!button || state.topicsBusy) return;
  const { act, name } = button.dataset;
  if (act === "remove" && !confirm(`Remove “${name}” from the daily email?`)) return;
  TOPIC_ACTIONS[act]?.(name);
});
$("usa-track").addEventListener("change", renderUsajobs);
$("usa-fetch").addEventListener("click", fetchPostings);
function addTaskFor(job) {
  if (!state.stateLoaded) return;
  state.tasks.push({ id: crypto.randomUUID(), jobId: job.id, text: `Apply: ${job.title} — ${job.organization}`, due: job.closeDate, done: false, created: Date.now() });
  renderTasks();
  renderUsajobs();
  persistState();
}

/** Re-read the sheet, then either ask about likely existing rows or go on to the cover-letter question. */
async function checkSheetThenApply(job) {
  state.busy.add(job.id);
  renderUsajobs();
  await loadSheet(true);
  state.busy.delete(job.id);
  const candidates = likelyApplications(job, state.apps);
  if (candidates.length) state.matchPrompt = { jobId: job.id, candidates };
  else state.askingCoverLetter = job.id;
  renderUsajobs();
}

/** The posting is already in the sheet under other wording: hide it for good, write nothing to the sheet. */
function confirmSameJob(job) {
  if (!state.stateLoaded) {
    msg("usa-action-msg", "Your saved app data didn't load, so this posting can't be remembered. Sign in again and retry.");
    return;
  }
  state.matchPrompt = null;
  state.matchedPostings.add(job.id);
  closeTaskFor(job, "done");
  persistState();
  renderUsajobs();
}

const POSTING_ACTIONS = {
  "task": addTaskFor,
  "applied": checkSheetThenApply,
  "different": (job) => { state.matchPrompt = null; state.askingCoverLetter = job.id; renderUsajobs(); },
  "same": confirmSameJob,
  "cancel": () => { state.askingCoverLetter = null; state.matchPrompt = null; renderUsajobs(); },
  "cl-yes": (job) => markApplied(job, true),
  "cl-no": (job) => markApplied(job, false),
  "reason": (job, button) => dismissPosting(job, button.dataset.reason),
  "other": openReasonDialog,
  "delete": (job) => dismissPosting(job, NO_REASON),
};

let reasonJob = null;
function openReasonDialog(job) {
  reasonJob = job;
  $("nr-job").textContent = `${job.title} — ${job.organization}`;
  $("nr-reason").value = "";
  $("nr-dialog").showModal();
}
$("nr-dialog").addEventListener("close", () => {
  const job = reasonJob;
  reasonJob = null;
  const reason = $("nr-reason").value.trim();
  if (job && $("nr-dialog").returnValue === "save" && reason) dismissPosting(job, reason);
});

$("usa").addEventListener("click", (ev) => {
  const button = ev.target.closest("button[data-act]");
  if (!button) return;
  const { act, job: id } = button.dataset;
  const job = state.usajobs?.jobs.find((j) => j.id === id);
  if (!job || !POSTING_ACTIONS[act] || state.busy.has(job.id)) return;
  button.closest("details")?.removeAttribute("open");
  POSTING_ACTIONS[act](job, button);
});
$("usa").addEventListener("toggle", (ev) => {
  if (!ev.target.open) return;
  for (const other of $("usa").querySelectorAll("details.menu[open]")) if (other !== ev.target) other.removeAttribute("open");
}, true);
document.addEventListener("click", (ev) => {
  for (const menu of document.querySelectorAll("details.menu[open]")) if (!menu.contains(ev.target)) menu.removeAttribute("open");
});
document.addEventListener("keydown", (ev) => {
  if (ev.key !== "Escape") return;
  const open = document.querySelector("details.menu[open]");
  if (!open) return;
  open.removeAttribute("open");
  open.querySelector("summary").focus();
});
$("days").value = store.get("followDays") || "21";
$("days").addEventListener("change", () => { store.set("followDays", $("days").value); renderFollow(); });
$("filter").addEventListener("input", renderTable);

$("add").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const text = $("task-text").value.trim();
  if (!text) return;
  state.tasks.push({ id: crypto.randomUUID(), text, due: $("task-due").value, done: false, created: Date.now() });
  $("task-text").value = "";
  $("task-due").value = "";
  renderTasks();
  persistState();
});
$("tasks").addEventListener("change", (ev) => {
  const task = state.tasks.find((t) => t.id === ev.target.dataset.id);
  if (!task) return;
  task.done = ev.target.checked;
  renderTasks();
  persistState();
});
$("tasks").addEventListener("click", (ev) => {
  const id = ev.target.dataset.del;
  if (!id) return;
  state.tasks = state.tasks.filter((t) => t.id !== id);
  renderTasks();
  renderUsajobs();
  persistState();
});
document.addEventListener("visibilitychange", () => { if (!document.hidden && google.isSignedIn()) loadSheet(false); });
new MutationObserver(drawCharts).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", drawCharts);
window.addEventListener("load", drawCharts);
new MutationObserver(() => {
  for (const cell of document.querySelectorAll(".stack td:not([data-l])")) {
    let i = 0;
    let prev = cell;
    while ((prev = prev.previousElementSibling)) i += prev.colSpan;
    cell.dataset.l = cell.closest("table").rows[0].cells[i]?.textContent || "";
  }
}).observe(document.body, { childList: true, subtree: true });

// ---------- start ----------
renderAll();
showView();
loadUsajobs();
detectFetch();
if (!CLIENT_ID || !SHEET_ID) {
  $("signin").disabled = true;
  setSignedIn(false, "Setup needed");
  msg("sheet-msg", "Add your Google OAuth client ID and sheet ID to config.js. See README.md → One-time Google setup.");
} else {
  google.initAuth(CLIENT_ID).catch((err) => { $("signin").disabled = true; msg("sheet-msg", err.message); });
}
