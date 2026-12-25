"use strict";
// ── What this page is ────────────────────────────────────────────────────
// This page holds no herb text. Reference data (names, the evidence behind
// every section, what the repo holds) is seed.json in the private saves
// repository, and the row's full citations are cite/<slug>.json there.
// Everything the owner types is committed to that repository as herbs/<slug>.json,
// one commit per save, so the file's history is the record of every earlier
// save. A draft written for him waits at drafts/<slug>.json and is loaded into
// the editor only when he asks. Unsaved edits also sit in this browser's
// localStorage until they are saved. The key to the repository is a GitHub
// token kept in this browser and sent to api.github.com and nowhere else.
const REPO = { owner: "jpayne8888", name: "monograph-bench-data", branch: "main" };
const SAVE_MARK = "Bench save";   // every commit this page makes starts with it
const SECTIONS = [
  { key: "overview", label: "Overview", guide: 220, rows: 7, hint: "The row's description. Locked for the v1 hundred; an edit here is a request to relock." },
  { key: "indications_text", label: "Indications", guide: 200, rows: 5 },
  { key: "identity", label: "Identity", guide: 300, rows: 6 },
  { key: "energetics_note", label: "Energetics", guide: 100, rows: 4 },
  { key: "spagyrics", label: "Spagyrics & correspondences", guide: 150, rows: 5 },
];
const LOCK_KEY = { overview: "overview", indications_text: "indications", identity: "identity", energetics_note: "energetics", spagyrics: "spagyrics", constituents: "constituents" };
const SOURCE_NAMES = /\b(Hoffmann|Chevallier|Gladstar|Skenderi|Culpeper|Grieve|Felter|Ellingwood|Scudder|Remington|Maier|Abascal|Yarnell|Rountree|Lininger|Tobyn|Menzies-Trull|Bartram|Weiss|Priest|Galen|Paracelsus|Gerard|Parkinson|Salmon|Pechey|Sayre|Cook|King|Wood|Green|Moore|Bone|Mills|Winston|Tyler|Duke|Maveric|Croll|Pereira|NIH|NIDDK|NTP|WHO|NCCIH|AHPA|EMA|BHP|LiverTox|LactMed)\b|A Modern Herbal|American Dispensatory|Commission E|Botanical Safety Handbook|Materia Medica/g;
// The reader gate's word lists. The built-in source names above are the
// fallback; when the store carries gate.json (written by the generator from
// the repository's own checkers) its lists replace them, so this page cannot
// drift from the gate. `british` maps a British spelling to the US one.
let GATE = { names: SOURCE_NAMES, british: null };
function useGate(g) {
  try {
    if (g && Array.isArray(g.sourceNames) && g.sourceNames.length) GATE.names = new RegExp("\\b(" + g.sourceNames.map(n => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")\\b", "g");
    if (g && g.british && typeof g.british === "object") GATE.british = g.british;
  } catch {}
}
const BANNED = [[":", "colon"], [";", "semicolon"], ["—", "em dash"]];
const LS = "mb2:draft:";
// The menu has two pages: the free fifty as settled 2026-09-21, and the
// next fifty as settled 2026-12-02 (a record marked shelf: "next"). Licorice,
// stays on the second page by ruling.
// Avicenna, Dioscorides, and Thomson are left out of SOURCE_NAMES because he
// has opened them as names an overview may carry.
let shelf = "first";
const shelfOf = slug => (S[slug] && S[slug].seed.shelf === "next") ? "next" : "first";
// A third page, shown only when the store carries batch.json: the herbs of
// the next release, picked out of the two shelves so he can work on them
// alone. {"name": "The next batch", "slugs": [...]}; a slug the seed does not
// hold is ignored.
let BATCH = new Set();
const onShelf = (slug, which) => which === "batch" ? BATCH.has(slug) : shelfOf(slug) === which;
function useBatch(b) {
  const slugs = b && Array.isArray(b.slugs) ? b.slugs.filter(sl => S[sl]) : [];
  BATCH = new Set(slugs);
  const btn = $("shelf-batch"); btn.hidden = !BATCH.size;
  if (BATCH.size) btn.textContent = (typeof b.name === "string" && b.name.trim() ? b.name.trim() : "The next batch") + " (" + BATCH.size + ")";
}
function showShelf(which) {
  shelf = which === "batch" && BATCH.size ? "batch" : which === "next" ? "next" : "first";
  $("shelf-first").setAttribute("aria-selected", String(shelf === "first"));
  $("shelf-next").setAttribute("aria-selected", String(shelf === "next"));
  $("shelf-batch").setAttribute("aria-selected", String(shelf === "batch"));
  try { localStorage.setItem("mb2:shelf", shelf); } catch {}
  paintNav();
}
const S = {};            // slug -> { seed, doc, edit, dirty, cites }
let ORDER = [], db = null, current = null, previewOn = false, unsubHerbs = null;
// The sections whose text in the app came after his save (published.json in the
// store): slug -> { save: the save's blob sha, fields }. They open on the app's
// text. A new save has a new sha, so it is always shown as he saved it.
let PUBLISHED = {};

// ── Small helpers ────────────────────────────────────────────────────────
const $ = id => document.getElementById(id);
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") n.className = v;
    else if (k === "text") n.textContent = v;
    else if (k === "html") n.innerHTML = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) n.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) n.append(c);
  return n;
};
const clone = o => JSON.parse(JSON.stringify(o));
const words = s => { const t = (s || "").replace(/[*_]/g, "").trim(); return t ? t.split(/\s+/).length : 0; };
const when = iso => iso ? new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";
const lsGet = k => { try { const v = localStorage.getItem(LS + k); return v ? JSON.parse(v) : null; } catch { return null; } };
const lsSet = (k, v) => { try { v ? localStorage.setItem(LS + k, JSON.stringify(v)) : localStorage.removeItem(LS + k); } catch {} };
// ── The saves repository ─────────────────────────────────────────────────
// A thin client for GitHub's REST API. `db` is this object once a key is held.
const TOKEN_KEY = "mb3:token", BLOB = "mb3:blob:", HANDLED = "mb3:handled:";
function makeStore(token) {
  const base = "https://api.github.com/repos/" + REPO.owner + "/" + REPO.name;
  async function call(path, opts = {}) {
    let r;
    try {
      r = await fetch(base + path, { method: opts.method || "GET", cache: "no-store", body: opts.body ? JSON.stringify(opts.body) : undefined,
        headers: { Authorization: "Bearer " + token, Accept: opts.raw ? "application/vnd.github.raw+json" : "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", ...(opts.body ? { "Content-Type": "application/json" } : {}) } });
    } catch { throw { code: "offline" }; }
    if (!r.ok) throw { code: r.status === 401 ? "unauthorized" : r.status === 403 || r.status === 429 ? "refused" : r.status === 404 ? "not_found" : r.status === 409 || r.status === 422 ? "conflict" : "http_" + r.status };
    return opts.raw ? r.text() : r.json();
  }
  const b64 = text => { const bytes = new TextEncoder().encode(text); let out = ""; for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(out); };
  const ref = "?ref=" + encodeURIComponent(REPO.branch);
  return {
    check: () => call(""),
    json: async path => JSON.parse(await call("/contents/" + path + ref, { raw: true })),
    // The files of one folder as { name: sha }. A folder that does not exist yet is empty.
    list: async dir => { try { const rows = await call("/contents/" + dir + ref); return Object.fromEntries(rows.filter(x => x.type === "file" && x.name.endsWith(".json")).map(x => [x.name.slice(0, -5), x.sha])); } catch (e) { if (e.code === "not_found") return {}; throw e; } },
    // One file's content by its sha, kept in this browser so a reload reads only what changed.
    blob: async sha => {
      try { const hit = localStorage.getItem(BLOB + sha); if (hit) return JSON.parse(hit); } catch {}
      const text = await call("/git/blobs/" + sha, { raw: true });
      try { localStorage.setItem(BLOB + sha, text); } catch {}
      return JSON.parse(text);
    },
    forget: keep => { try { for (let i = localStorage.length - 1; i >= 0; i--) { const k = localStorage.key(i); if (k && k.startsWith(BLOB) && !keep.has(k.slice(BLOB.length))) localStorage.removeItem(k); } } catch {} },
    // Commit one herb. `sha` is the file as this browser last saw it: GitHub refuses the
    // write when the file has moved on since, which is how a newer save is never overwritten unseen.
    put: async (slug, doc, sha, message) => { const r = await call("/contents/herbs/" + slug + ".json", { method: "PUT", body: { message, branch: REPO.branch, content: b64(JSON.stringify(doc, null, 1) + "\n"), ...(sha ? { sha } : {}) } }); return r.content.sha; },
    history: slug => call("/commits?per_page=25&sha=" + encodeURIComponent(REPO.branch) + "&path=" + encodeURIComponent("herbs/" + slug + ".json")),
    at: async (slug, commit) => JSON.parse(await call("/contents/herbs/" + slug + ".json?ref=" + commit, { raw: true })),
  };
}
const handledDraft = slug => { const s = S[slug]; if (s && s.draftHandled) return s.draftHandled; try { return localStorage.getItem(HANDLED + slug); } catch { return null; } };
const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
function grow(t) { t.style.height = "auto"; t.style.height = (t.scrollHeight + 2) + "px"; }

// What the editor holds for a herb: the texts, the compounds, the preparation.
const editable = d => ({
  overview: d.overview || "", indications_text: d.indications_text || "", identity: d.identity || "",
  energetics_note: d.energetics_note || "", spagyrics: d.spagyrics || "",
  constituents: clone(d.constituents || []), preparation: clone(d.preparation || {}),
});
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// A short fingerprint of a saved version. Unsaved edits remember the one they
// were started from, so a newer saved version underneath them can be noticed.
const fp = d => { const t = JSON.stringify(editable(d)); let h = 5381; for (let i = 0; i < t.length; i++) h = ((h << 5) + h + t.charCodeAt(i)) | 0; return t.length + ":" + h; };

// The sheet's own markup: **bold** and _italic_, the same rule as domain/cautionText.ts.
function renderMarkup(text) {
  const re = /\*\*(.+?)\*\*|(?<![\w_])_(?=\S)([^_\n]+?)(?<=\S)_(?![\w_])/gs;
  const paras = (text || "").split(/\n\s*\n/);
  return paras.map(p => {
    let out = "", last = 0, m;
    while ((m = re.exec(p)) !== null) {
      out += esc(p.slice(last, m.index));
      out += m[1] !== undefined ? "<b>" + esc(m[1]) + "</b>" : "<i>" + esc(m[2]) + "</i>";
      last = m.index + m[0].length;
    }
    out += esc(p.slice(last));
    return "<p>" + out.replace(/\n/g, "<br>") + "</p>";
  }).join("");
}

// The checks the repo's gates would run on this text, as chips.
function gateChips(text, opts = {}) {
  const chips = [];
  for (const [ch, name] of (opts.punctuation === false ? [] : BANNED)) { const n = (text.match(new RegExp(ch === "—" ? "—" : "\\" + ch, "g")) || []).length; if (n) chips.push(el("span", { class: "chip warn", title: "The monograph gate refuses a " + name + " in reader prose" }, n + " " + name + (n > 1 ? "s" : ""))); }
  const names = [...new Set((text.match(GATE.names) || []))];
  if (names.length) chips.push(el("span", { class: "chip warn", title: "A source name reaching a reader fails the reader gate" }, "names " + names.join(", ")));
  const brit = [];
  if (GATE.british) for (const w of new Set(text.toLowerCase().match(/[a-z]+/g) || [])) if (Object.prototype.hasOwnProperty.call(GATE.british, w)) brit.push(w + " \u2192 " + GATE.british[w]);
  if (/\b[Aa]\s+herb(?:s|al|alist|alists|alism)?\b(?!aceous)/.test(text)) brit.push("a herb \u2192 an herb");
  if (brit.length) chips.push(el("span", { class: "chip warn", title: "The spelling gate holds new text to US spelling" }, "spelling " + brit.slice(0, 4).join(", ") + (brit.length > 4 ? " and " + (brit.length - 4) + " more" : "")));
  return chips;
}
function wordChip(text, guide) {
  const n = words(text);
  if (!guide) return el("span", { class: "chip", text: n + " words" });
  const over = n > guide;
  return el("span", { class: "chip" + (over ? " warn" : ""), title: over ? "Over the section's guide of " + guide + ". A guide, not a cap." : "Guide " + guide }, n + " / " + guide);
}

// A row of gate chips under a field that has no heading of its own, repainted as he types.
function chipRow(text, opts) {
  const row = el("div", { class: "meta" }, gateChips(text || "", opts));
  return { row, paint: v => row.replaceChildren(...gateChips(v || "", opts)) };
}

// ── Sources ──────────────────────────────────────────────────────────────
// An evidence line names its author the way the writer did ("Felter & Lloyd /
// Grieve", "Cook via Wood"). Split it into names and find the row's citations
// that carry them, so the paraphrase sits one click under the line it supports.
function authorTokens(author) {
  return (author || "").replace(/\(.*?\)/g, "").split(/\s*(?:\/|;|,|\bvia\b|\band\b)\s*/i)
    .map(t => t.replace(/['’]s\b/g, "").replace(/\b\d{4}\b/g, "").trim()).filter(t => t.length > 1);
}
function matchCites(author, cites) {
  const toks = authorTokens(author).map(t => t.toLowerCase());
  if (!toks.length || !cites) return [];
  return cites.filter(c => { const a = (c.author || "").toLowerCase(); return toks.some(t => a === t || a.startsWith(t + " ") || a.startsWith(t + ",") || a.startsWith(t + " &") || t.startsWith(a)); });
}
const CLAIM_LABELS = { claimed_temperature: "temp", claimed_temperature_degree: "deg", claimed_moisture: "moist", claimed_moisture_degree: "deg", claimed_planet: "planet", claimed_tastes: "tastes", claimed_actions: "actions" };
function citeBlock(c, sectionKey) {
  const claims = [];
  if (sectionKey === "energetics_note" || sectionKey === "spagyrics") {
    for (const k of ["claimed_temperature", "claimed_temperature_degree", "claimed_moisture", "claimed_moisture_degree", "claimed_planet", "claimed_tastes"]) {
      if (c[k]) claims.push(el("span", { text: CLAIM_LABELS[k] + " " + (Array.isArray(c[k]) ? c[k].join(", ") : c[k]) }));
    }
  }
  const extra = [];
  const pick = (k, label) => { if (c[k]) extra.push(el("div", { class: "para" }, el("span", { class: "ref-label", text: label }), " ", Array.isArray(c[k]) ? c[k].join("; ") : c[k])); };
  if (sectionKey === "constituents") pick("claimed_constituents", "Constituents");
  if (sectionKey === "preparation") { pick("claimed_prep_notes", "Preparation"); pick("claimed_part_notes", "Parts"); }
  if (sectionKey === "identity") pick("claimed_part_notes", "Parts");
  return el("div", { class: "cite" },
    el("div", { class: "work" }, el("span", { class: "who", text: c.author }), ", " + (c.work || ""), c.era ? el("span", { class: "era", text: c.era }) : null),
    c.excerpt ? el("div", { class: "ex", text: c.excerpt }) : null,
    claims.length ? el("div", { class: "claims" }, claims) : null,
    extra,
    c.paraphrase ? el("div", { class: "para", text: c.paraphrase }) : null);
}
function sourcesPanel(slug, key, labelOverride) {
  const s = S[slug];
  const ev = ((s.seed.evidence || {})[key]) || [];
  const real = ev.filter(e => e.author && e.author !== "note" && e.author !== "row");
  const notes = ev.filter(e => !e.author || e.author === "note" || e.author === "row");
  const box = el("div", { class: "src" });
  box.append(el("h4", {}, el("span", { text: labelOverride || "Behind this section" }), el("span", { class: "n", text: real.length ? real.length + (real.length === 1 ? " source" : " sources") : "" })));
  if (!real.length && !notes.length) { box.append(el("p", { class: "none", text: "No evidence is recorded for this section yet." })); return box; }
  const cards = el("div", { class: "cards" });
  for (const e of real) {
    const matched = matchCites(e.author, s.cites);
    const era = matched[0]?.era;
    const card = el("div", { class: "card" + (era === "historical" ? " hist" : era === "contemporary" ? " cont" : "") },
      el("div", {}, el("span", { class: "who", text: e.author }), e.work ? el("span", { class: "work", text: ", " + e.work }) : null),
      e.support ? el("div", { class: "sup", text: e.support }) : null);
    if (matched.length) {
      const det = el("details", {}, el("summary", { text: "Read the source" + (matched.length > 1 ? " (" + matched.length + ")" : "") }));
      det.addEventListener("toggle", () => { if (det.open && det.childElementCount === 1) for (const c of matched) det.append(citeBlock(c, key)); }, { once: false });
      card.append(det);
    } else if (s.cites === null) {
      card.append(el("div", { class: "none", text: "Loading the row's citations." }));
    }
    cards.append(card);
  }
  box.append(cards);
  if (notes.length) box.append(el("div", { class: "notes" }, el("h4", { text: "Notes on the writing" }),
    el("ul", {}, notes.map(n => el("li", {}, el("b", { text: (n.work || "note") + ". " }), n.support || "")))));
  return box;
}

// ── Rendering one herb ───────────────────────────────────────────────────
function textField(slug, key, getter, setter, rows, onchange) {
  const t = el("textarea", { rows: rows || 4, id: "f-" + slug + "-" + key.replace(/[^a-z0-9_-]/gi, "_"), spellcheck: "true" });
  t.value = getter();
  t.addEventListener("input", () => { setter(t.value); grow(t); markDirty(slug); onchange && onchange(t.value); });
  t.addEventListener("keydown", e => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && (e.key === "b" || e.key === "i")) { e.preventDefault(); wrap(t, e.key === "b" ? "**" : "_"); }
  });
  requestAnimationFrame(() => grow(t));
  return t;
}
function wrap(t, mark) {
  const a = t.selectionStart, b = t.selectionEnd, v = t.value;
  const sel = v.slice(a, b);
  const lead = sel.match(/^\s*/)[0], trail = sel.match(/\s*$/)[0], core = sel.trim();
  let next, ca, cb;
  if (core.startsWith(mark) && core.endsWith(mark) && core.length >= mark.length * 2) {
    const inner = core.slice(mark.length, core.length - mark.length);
    next = v.slice(0, a) + lead + inner + trail + v.slice(b); ca = a + lead.length; cb = ca + inner.length;
  } else {
    next = v.slice(0, a) + lead + mark + core + mark + trail + v.slice(b); ca = a + lead.length + mark.length; cb = ca + core.length;
  }
  t.value = next; t.setSelectionRange(ca, cb); t.dispatchEvent(new Event("input", { bubbles: true })); t.focus();
}
function toolbar(t) {
  return el("div", { class: "toolbar" },
    el("button", { type: "button", class: "b", title: "Bold (Ctrl+B)", "aria-label": "Bold", text: "B", onclick: () => wrap(t, "**") }),
    el("button", { type: "button", class: "i", title: "Italic (Ctrl+I)", "aria-label": "Italic", text: "I", onclick: () => wrap(t, "_") }),
    el("span", { class: "hint", text: "**bold** and _italic_ as the page prints them" }));
}

function renderHerb(slug) {
  const s = S[slug], d = s.doc, ed = s.edit;
  const locked = new Set(d.locked || []);
  const wrapEl = $("wrap"); wrapEl.replaceChildren();
  $("topbar-name").textContent = d.name;

  const head = el("div", { class: "herb-head" },
    el("div", {}, el("h2", { class: d.done ? "done" : "", id: "h2-" + slug, text: d.name }), " ",
      el("span", { class: "latin", text: d.latin || "" })),
    el("div", { class: "actions" },
      el("button", { type: "button", id: "preview-btn", "aria-pressed": String(previewOn), text: previewOn ? "Hide the page view" : "Show as the page prints", onclick: () => { previewOn = !previewOn; renderHerb(slug); } }),
      el("button", { type: "button", id: "done-btn", text: d.done ? "Done · undo" : "Mark done", title: d.done ? "Marked done " + when(d.doneAt) + ". Still editable." : "Grays it out in the list. It stays editable.", onclick: () => toggleDone(slug) }),
      el("button", { type: "button", class: "primary", id: "save-btn", text: "Save", onclick: () => save(slug) })),
    el("div", { class: "status", id: "status" }));
  wrapEl.append(head);
  // A waiting draft is offered until he loads or dismisses it. That choice is
  // remembered here at once (so redrawing the sheet does not bring the offer
  // back mid-edit) and written into his next save as `draftSha` (so no other
  // device offers the same draft again). A new draft has a new sha and is
  // offered afresh. This page never deletes or writes under drafts/.
  const dr = s.draft, DKEYS = ["overview", "indications_text", "identity", "energetics_note", "spagyrics", "constituents", "preparation"];
  const handled = s.draftSha && (handledDraft(slug) === s.draftSha || d.draftSha === s.draftSha);
  const carries = dr && !handled ? DKEYS.filter(k => k in dr && !same(dr[k], ed[k])) : [];
  if (carries.length) {
    const label = k => k === "indications_text" ? "indications" : k === "energetics_note" ? "energetics" : k;
    const settle = () => { try { localStorage.setItem(HANDLED + slug, s.draftSha); } catch {} s.draftHandled = s.draftSha; };
    const stale = dr.at && d.savedAt && dr.at < d.savedAt;
    wrapEl.append(el("div", { class: "draft", id: "draft" },
      el("h4", { text: "A draft is waiting" }),
      el("p", { text: "Written " + (when(dr.at) || "at an unrecorded time") + (dr.by ? " by " + dr.by : "") + ". It differs from what is in the editor in " + carries.map(label).join(", ") + ". Loading it changes the editor only. Nothing is saved until you save." }),
      stale ? el("p", { class: "outside", text: "You saved this herb after the draft was written, so the draft may not have seen your latest text." }) : null,
      dr.note ? el("p", { text: dr.note }) : null,
      el("button", { type: "button", class: "quiet", id: "draft-load", text: "Load the draft into the editor", onclick: () => { for (const k of carries) ed[k] = clone(dr[k]); settle(); renderHerb(slug); markDirty(slug); $("note").textContent = "Loaded the draft. Nothing is written until you save."; } }),
      " ",
      el("button", { type: "button", class: "quiet", id: "draft-dismiss", text: "Dismiss the draft", onclick: () => { settle(); renderHerb(slug); $("note").textContent = "The draft is dismissed on this browser. Your next save of this herb records that for your other devices."; } })));
  }

  for (const sec of SECTIONS) {
    const t = textField(slug, sec.key, () => ed[sec.key], v => { ed[sec.key] = v; }, sec.rows, v => paintMeta(slug, sec.key, v, sec.guide));
    const meta = el("span", { class: "meta", id: "meta-" + sec.key });
    const edit = el("div", { class: "edit" },
      el("div", { class: "sec-head" }, el("h3", { text: sec.label }), meta),
      toolbar(t), t);
    if (previewOn) edit.append(el("div", { class: "preview", id: "pv-" + sec.key, html: renderMarkup(ed[sec.key]) }));
    const repoText = (s.seed[sec.key] || "").trim();
    if (s.fromStore && repoText && repoText !== (d[sec.key] || "").trim()) {
      edit.append(el("details", { class: "repo" }, el("summary", { text: "The repo's text differs from what is saved here" }),
        el("div", { class: "ref", text: repoText }),
        el("div", {}, el("button", { type: "button", class: "quiet", text: "Use the repo's text", onclick: () => { ed[sec.key] = repoText; renderHerb(slug); markDirty(slug); } }))));
    }
    if (sec.key === "overview" && s.seed.previous_overview) {
      const pv = s.seed.previous_overview;
      const note = el("span", { text: "" });
      const copyBtn = el("button", { type: "button", text: "Copy your version", onclick: async () => {
        try { await navigator.clipboard.writeText(pv.text); note.textContent = "Copied. Paste it into the Overview field above."; }
        catch { const r = document.createRange(); r.selectNodeContents(ytext); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); note.textContent = "Selected. Copy it with Ctrl+C."; }
      } });
      const ytext = el("div", { class: "ytext", text: pv.text });
      edit.append(el("div", { class: "yours" },
        el("div", { class: "yhead" }, el("h4", { text: "Your earlier overview" }), el("span", { class: "ywhen", text: "Written by you " + pv.written + ", replaced " + pv.replaced + " by the batch rewrite, locked unread" })),
        ytext,
        el("div", { class: "yfoot" }, note, copyBtn)));
    }
    const section = el("section", { class: "sec", id: "sec-" + sec.key }, edit, sourcesPanel(slug, sec.key));
    wrapEl.append(section);
    paintMeta(slug, sec.key, ed[sec.key], sec.guide);
  }

  // Constituents: per part, each compound a name, an amount and what it does.
  const cmeta = el("span", { class: "meta" }, locked.has("constituents") ? el("span", { class: "chip lock", text: "Locked" }) : null,
    el("span", { class: "chip", text: ed.constituents.reduce((n, p) => n + p.items.length, 0) + " compounds · guide 30 words each" }));
  const cbox = el("div", { class: "cpart" });
  const drawConst = () => {
    cbox.replaceChildren();
    ed.constituents.forEach(p => {
      cbox.append(el("div", { class: "part-label", text: p.part }));
      p.items.forEach((it, ii) => {
        const name = el("input", { type: "text", class: "cell", "aria-label": "Compound", value: it.name || "" });
        name.addEventListener("input", () => { it.name = name.value; markDirty(slug); });
        const amt = el("input", { type: "text", class: "cell amt", "aria-label": "Amount", placeholder: "amount", value: it.amount || "" });
        amt.addEventListener("input", () => { it.amount = amt.value; if (!it.amount) delete it.amount; markDirty(slug); });
        const rm = el("button", { type: "button", class: "quiet", "aria-label": "Remove " + (it.name || "compound"), text: "Remove", onclick: () => { p.items.splice(ii, 1); markDirty(slug); drawConst(); } });
        const cc = chipRow(it.does);
        const does = textField(slug, "c-" + p.part + "-" + ii, () => it.does || "", v => { it.does = v; }, 2, cc.paint);
        cbox.append(el("div", { class: "crow" }, name, amt, rm, does), cc.row);
      });
      cbox.append(el("div", {}, el("button", { type: "button", class: "quiet", text: "Add a compound to " + p.part, onclick: () => { p.items.push({ name: "", does: "" }); markDirty(slug); drawConst(); } })));
    });
    if (!ed.constituents.length) cbox.append(el("p", { class: "none", text: "No constituents are listed for this herb." }));
  };
  drawConst();
  wrapEl.append(el("section", { class: "sec", id: "sec-constituents" }, el("div", { class: "edit" }, el("div", { class: "sec-head" }, el("h3", { text: "Constituents" }), cmeta), cbox), sourcesPanel(slug, "constituents")));

  // Preparation: one authored text per part. Where none is authored yet, what
  // the page shows now sits beside the empty field as the thing to replace.
  const pedit = el("div", { class: "edit" }, el("div", { class: "sec-head" }, el("h3", { text: "Preparation" }), el("span", { class: "meta" }, el("span", { class: "chip", text: (s.seed.parts || []).length + (s.seed.parts?.length === 1 ? " part" : " parts") }))));
  const parts = [...new Set([...(s.seed.parts || []), ...Object.keys(ed.preparation)])];
  for (const part of parts) {
    pedit.append(el("div", { class: "part-label", text: part }));
    const pc = chipRow(ed.preparation[part], { punctuation: false });
    const t = textField(slug, "prep-" + part, () => ed.preparation[part] || "", v => { if (v.trim()) ed.preparation[part] = v; else delete ed.preparation[part]; }, 4, pc.paint);
    pedit.append(toolbar(t), t, pc.row);
    if (previewOn && ed.preparation[part]) pedit.append(el("div", { class: "preview", html: renderMarkup(ed.preparation[part]) }));
    const now = (s.seed.pagePrep || {})[part];
    if (now && !(ed.preparation[part] || "").trim()) pedit.append(el("div", { class: "ref-label", text: "What the page shows now" }), el("div", { class: "ref", text: now }));
  }
  if (!parts.length) pedit.append(el("p", { class: "none", text: "The row names no part." }));
  if (s.seed.prepShared && s.seed.prepShared.length > 1) pedit.append(el("p", { class: "none", text: "These parts share one text on the page, so saving any of them sets all: " + s.seed.prepShared.join(", ") + "." }));
  wrapEl.append(el("section", { class: "sec", id: "sec-preparation" }, pedit, sourcesPanel(slug, "preparation")));

  // Every citation on the row, for reading beyond what the evidence names.
  const all = el("details", { class: "fold", id: "allcites" }, el("summary", { text: "Every citation on the row (" + (s.seed.sourceCount || 0) + ")" }));
  all.addEventListener("toggle", () => { if (all.open && all.childElementCount === 1) drawAllCites(slug, all); });
  wrapEl.append(all);

  // Earlier saves of this herb, each restorable into the editor.
  const hist = el("details", { class: "fold", id: "history" }, el("summary", { text: "Earlier saves" }));
  hist.addEventListener("toggle", () => { if (hist.open && !hist.dataset.drawn) { hist.dataset.drawn = "1"; drawHistory(slug, hist); } });
  wrapEl.append(hist);

  wrapEl.append(el("div", { class: "foot" }, el("span", { class: "note", id: "note" }), el("button", { type: "button", class: "primary", id: "save-btn-2", text: "Save " + d.name, onclick: () => save(slug) })));
  paintStatus(slug);
}

function paintMeta(slug, key, text, guide) {
  const m = $("meta-" + key); if (!m) return;
  const s = S[slug]; const locked = new Set(s.doc.locked || []);
  m.replaceChildren((locked.has(key) || locked.has(LOCK_KEY[key])) ? el("span", { class: "chip lock", title: "Locked in the repo. An edit here is read as a request to relock.", text: "Locked" }) : null, wordChip(text, guide), ...gateChips(text || ""));
  const pv = $("pv-" + key); if (pv) pv.innerHTML = renderMarkup(text);
}

function drawAllCites(slug, box) {
  const s = S[slug];
  if (!s.cites) { box.append(el("p", { class: "none", text: s.cites === null ? "Still loading the row's citations." : "The row's citations could not be loaded." })); return; }
  const list = el("div", { class: "allcites" });
  const sorted = [...s.cites].sort((a, b) => (a.era || "").localeCompare(b.era || "") || (a.author || "").localeCompare(b.author || ""));
  for (const c of sorted) {
    const card = el("div", { class: "card " + (c.era === "historical" ? "hist" : c.era === "contemporary" ? "cont" : "") },
      el("div", {}, el("span", { class: "who", text: c.author }), el("span", { class: "work", text: ", " + (c.work || "") }), c.era ? el("span", { class: "era", text: c.era }) : null),
      c.excerpt ? el("div", { class: "ex", text: c.excerpt }) : null);
    if (c.paraphrase || c.claimed_prep_notes || c.claimed_constituents) {
      const det = el("details", {}, el("summary", { text: "Read more" }));
      det.addEventListener("toggle", () => { if (det.open && det.childElementCount === 1) det.append(citeBlock(c, "all")); });
      card.append(det);
    }
    list.append(card);
  }
  box.append(list);
}

async function drawHistory(slug, box) {
  if (!db) { box.append(el("p", { class: "none", text: "The saves repository is not reachable from this view." })); return; }
  try {
    const commits = await db.history(slug);
    if (!commits.length) { box.append(el("p", { class: "none", text: "No saves yet. The first save starts the record." })); return; }
    const ul = el("ul", { class: "hist-list" });
    for (const c of commits) {
      const msg = (c.commit.message || "").split("\n")[0], at = c.commit.author.date;
      const placed = msg.startsWith("Bench import"), mine = placed || msg.startsWith(SAVE_MARK);
      ul.append(el("li", {}, el("span", { class: "when", text: when(at) }),
        el("span", { class: "what" + (mine ? "" : " outside"), text: placed ? "placed on the first Bench outside a save" : mine ? (msg.split(" · ")[1] || "saved") : "Changed outside the bench. " + msg }),
        el("button", { type: "button", class: "quiet", text: "Load into the editor", onclick: async () => {
          try { const v = await db.at(slug, c.sha); S[slug].edit = editable(v); renderHerb(slug); markDirty(slug); $("note").textContent = "Loaded the save from " + when(at) + ". Nothing is written until you save."; }
          catch (e) { $("note").textContent = "That save could not be read (" + (e && e.code || "error") + ")."; }
        } })));
    }
    box.append(ul);
  } catch (e) { box.append(el("p", { class: "none", text: "Could not read the earlier saves (" + (e && e.code || "error") + ")." })); }
}

// ── State and status ─────────────────────────────────────────────────────
function markDirty(slug) {
  const s = S[slug];
  const was = s.dirty;
  s.dirty = !same(s.edit, editable(s.doc));
  if (!was && s.dirty) s.base = fp(s.doc);
  if (!s.dirty) { s.newer = false; s.base = fp(s.doc); }
  lsSet(slug, s.dirty ? { edit: s.edit, at: Date.now(), base: s.base } : null);
  paintStatus(slug); paintNav();
}
function paintStatus(slug) {
  const s = S[slug]; if (slug !== current) return;
  const st = $("status"); if (!st) return;
  const bits = [];
  if (s.dirty) {
    bits.push(el("span", { class: "unsaved", text: "Unsaved changes" }));
    if (s.newer) bits.push(el("span", { class: "newer", id: "newer-note", text: "A newer version was saved after you began editing. Your edits are hiding it." }));
    bits.push(el("button", { type: "button", id: "discard-btn", text: s.armed ? "Press again to discard your edits" : "Discard my edits and load the latest", onclick: () => discard(slug) }));
  }
  else if (s.doc.savedAt) bits.push(el("span", { text: "Saved " + when(s.doc.savedAt) + (s.doc.saves ? " · " + s.doc.saves + (s.doc.saves === 1 ? " save" : " saves") : "") }));
  else bits.push(el("span", { text: "Not yet saved on this bench" }));
  if ((s.published || []).length) bits.push(el("span", { id: "published-note", text: s.published.map(k => SECTIONS.find(x => x.key === k)?.label || k).join(" and ") + " as the app holds it, newer than this save" }));
  if (s.doc.done) bits.push(el("span", { text: "Marked done " + when(s.doc.doneAt) }));
  const lk = (s.doc.locked || []).length; if (lk) bits.push(el("span", { text: lk + " of 6 sections locked in the repo" }));
  st.replaceChildren(...bits);
  for (const id of ["save-btn", "save-btn-2"]) { const b = $(id); if (b) b.disabled = !db || !s.dirty; }
}
// Drop this herb's unsaved edits and show the latest saved version. The
// viewer shows no confirm dialogs, so the button asks for a second press.
function discard(slug) {
  const s = S[slug];
  if (!s.armed) { s.armed = true; paintStatus(slug); clearTimeout(s.armTimer); s.armTimer = setTimeout(() => { s.armed = false; paintStatus(slug); }, 6000); return; }
  clearTimeout(s.armTimer); s.armed = false;
  s.edit = editable(s.doc); s.dirty = false; s.newer = false; s.overwrite = false; s.base = fp(s.doc); lsSet(slug, null);
  if (current === slug) { renderHerb(slug); const n = $("note"); if (n) n.textContent = "Your unsaved edits were discarded. This is the latest saved version."; }
  paintNav();
}
function paintNav() {
  const q = ($("find").value || "").trim().toLowerCase();
  let dirty = 0, done = 0, total = 0;
  for (const slug of ORDER) {
    const s = S[slug]; const li = $("li-" + slug); if (!li) continue;
    li.classList.toggle("done", !!s.doc.done);
    const onPage = onShelf(slug, shelf);
    li.hidden = q ? !(s.doc.name.toLowerCase().includes(q) || (s.doc.latin || "").toLowerCase().includes(q) || slug.includes(q)) : !onPage;
    const marks = li.querySelector(".marks"); marks.replaceChildren();
    if (s.dirty) marks.append(el("span", { class: "dot", title: "Unsaved changes" }));
    if ((s.doc.locked || []).length) marks.append(el("span", { class: "lockmark", title: "Sections locked in the repo", text: s.doc.locked.length + "L" }));
    marks.append(el("span", { class: "tick", "aria-hidden": "true", text: s.doc.done ? "✓" : "" }));
    li.querySelector("button").setAttribute("aria-current", slug === current ? "true" : "false");
    if (s.dirty) dirty++; if (onPage) { total++; if (s.doc.done) done++; }
  }
  $("counts").textContent = done + " of " + total + " done" + (dirty ? " · " + dirty + " unsaved" : "");
  const sa = $("save-all"); sa.hidden = !(dirty > 1 && db); sa.textContent = "Save all " + dirty;
}

function select(slug) {
  current = slug;
  renderHerb(slug);
  if (!onShelf(slug, shelf)) showShelf(shelfOf(slug)); else paintNav();
  try { history.replaceState(null, "", "#" + slug); } catch {}
  $("sheet").scrollTop = 0;
  $("app").classList.remove("nav-open"); $("nav-toggle").setAttribute("aria-expanded", "false");
  if (S[slug].cites === undefined) loadCites(slug);
}
async function loadCites(slug) {
  const s = S[slug]; s.cites = null;
  try { s.cites = db ? await db.json("cite/" + slug + ".json") : false; } catch { s.cites = false; }
  if (current === slug) {
    // Redraw only the source panels, so typing is not disturbed.
    for (const key of [...SECTIONS.map(x => x.key), "constituents", "preparation"]) {
      const sec = $("sec-" + key); if (!sec) continue;
      sec.querySelector(".src")?.replaceWith(sourcesPanel(slug, key));
    }
  }
}

// ── Saving ───────────────────────────────────────────────────────────────
function changedKeys(a, b) {
  const out = [];
  for (const k of ["overview", "indications_text", "identity", "energetics_note", "spagyrics", "constituents", "preparation"]) if (!same(a[k], b[k])) out.push(k === "indications_text" ? "indications" : k === "energetics_note" ? "energetics" : k);
  return out;
}
async function save(slug, opts = {}) {
  const s = S[slug]; const note = $("note");
  if (!db) { if (note) { note.textContent = "This view cannot save."; note.className = "note err"; } return false; }
  if (s.newer && !s.overwrite) {
    s.overwrite = true;
    if (note) { note.className = "note err"; note.textContent = "A newer version was saved after you began editing. Saving now replaces it with your edits. Press Save again to do that, or discard your edits to load it."; }
    return false;
  }
  if (s.seed.prepShared && s.seed.prepShared.length > 1) {
    const base = editable(s.doc).preparation;
    const changed = s.seed.prepShared.find(p => s.edit.preparation[p] !== base[p]) || s.seed.prepShared[0];
    for (const p of s.seed.prepShared) s.edit.preparation[p] = s.edit.preparation[changed];
  }
  const now = new Date().toISOString();
  const changed = changedKeys(s.edit, editable(s.doc));
  const doc = { slug, name: s.seed.name, latin: s.seed.latin || "", order: s.seed.order, ...clone(s.edit),
    done: "done" in opts ? opts.done : !!s.doc.done, doneAt: "done" in opts ? (opts.done ? now : null) : (s.doc.doneAt || null),
    savedAt: now, saves: (s.doc.saves || 0) + 1, locked: s.doc.locked || [] };
  const seenDraft = handledDraft(slug) || s.doc.draftSha; if (seenDraft) doc.draftSha = seenDraft;
  if (note) { note.textContent = "Saving…"; note.className = "note"; }
  for (const id of ["save-btn", "save-btn-2", "done-btn"]) { const b = $(id); if (b) b.disabled = true; }
  // A write that never answers would otherwise leave "Saving…" up and the buttons dead for good;
  // after twenty seconds the save is given up, the edits stay in this browser, and the note says so.
  const patient = p => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej({ code: "timeout" }), 20000))]);
  try {
    doc.changed = changed;
    s.sha = await patient(db.put(slug, doc, s.sha, SAVE_MARK + " " + s.seed.name + " · " + (changed.join(", ") || ("done" in opts ? (opts.done ? "marked done" : "done undone") : "saved"))));
    try { localStorage.setItem(BLOB + s.sha, JSON.stringify(doc)); } catch {}
    s.published = []; s.doc = { ...s.seed, ...doc }; s.fromStore = true; s.edit = editable(s.doc); s.dirty = false; s.newer = false; s.overwrite = false; s.base = fp(s.doc); lsSet(slug, null);
    if (current === slug) { renderHerb(slug); const n = $("note"); if (n) n.textContent = "Saved " + when(now) + (changed.length ? " · " + changed.join(", ") : "") + "."; }
    paintNav();
    return true;
  } catch (e) {
    const code = e && e.code;
    const n = $("note"); if (n) { n.className = "note err"; n.textContent = code === "timeout" ? "GitHub did not answer in twenty seconds. Your edits are kept in this browser. Reload the page and save again." : code === "conflict" ? "This herb was saved somewhere else after this page loaded it, so the save was refused. Your edits are kept in this browser. Reload the page to see the newer save." : code === "unauthorized" ? "GitHub no longer accepts this browser's key. Your edits are kept in this browser. Remove the key and paste a new one." : code === "refused" ? "GitHub refused the write. The key may lack write access to the saves repository. Your edits are kept in this browser." : code === "offline" ? "GitHub could not be reached. Your edits are kept in this browser. Try again when the connection is back." : "Not saved (" + (code || "error") + "). Your edits are kept in this browser. Try again."; }
    for (const id of ["save-btn", "save-btn-2", "done-btn"]) { const b = $(id); if (b) b.disabled = false; }
    return false;
  }
}
async function toggleDone(slug) { await save(slug, { done: !S[slug].doc.done }); }
async function saveAll() { for (const slug of ORDER) if (S[slug].dirty) { current === slug || select(slug); const ok = await save(slug); if (!ok) break; } }

function backup() {
  const all = ORDER.map(slug => ({ ...S[slug].doc, unsaved: S[slug].dirty ? S[slug].edit : undefined }));
  const date = new Date().toISOString().slice(0, 10);
  const url = URL.createObjectURL(new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), herbs: all }, null, 1)], { type: "application/json" }));
  const a = el("a", { href: url, download: "monograph-bench-" + date + ".json" });
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 10000);
  $("store-note").textContent = "Backup downloaded.";
}

// ── Start ────────────────────────────────────────────────────────────────
function buildNav() {
  const ol = $("herbs"); ol.replaceChildren();
  for (const slug of ORDER) {
    const s = S[slug];
    ol.append(el("li", { id: "li-" + slug }, el("button", { type: "button", onclick: () => select(slug) },
      el("span", { class: "name", text: s.doc.name }), el("span", { class: "marks" }), el("span", { class: "latin", text: s.doc.latin || "" }))));
  }
}
function applyStoreDoc(slug, data) {
  const s = S[slug]; if (!s) return;
  const pub = PUBLISHED[slug], later = pub && pub.save === s.sha ? pub.fields.filter(k => typeof s.seed[k] === "string" && s.seed[k].trim()) : [];
  if (later.length) data = { ...data, ...Object.fromEntries(later.map(k => [k, s.seed[k]])) };
  s.published = later;
  const merged = { ...s.seed, ...data, evidence: s.seed.evidence, flags: s.seed.flags, parts: s.seed.parts, pagePrep: s.seed.pagePrep, locked: s.seed.locked };
  const wasDirty = s.dirty;
  s.doc = merged; s.fromStore = true;
  if (!wasDirty) { s.edit = editable(merged); s.base = fp(merged); s.newer = false; }
  else {
    s.dirty = !same(s.edit, editable(merged));
    s.newer = s.dirty && fp(merged) !== s.base;
    if (!s.dirty) { s.newer = false; s.base = fp(merged); lsSet(slug, null); }
  }
  if (current === slug && !wasDirty && !document.activeElement?.closest?.("textarea, input")) renderHerb(slug);
  else if (current === slug) paintStatus(slug);
}

// Read what the repository holds now and lay it over the page: his saves, and
// any draft waiting for him. Called at the start and whenever the page is
// looked at again, so a save made on another device shows up without a reload.
let syncing = false, lastSync = 0;
async function sync() {
  if (!db || syncing) return; syncing = true;
  try {
    const [herbs, drafts] = await Promise.all([db.list("herbs"), db.list("drafts")]);
    const jobs = [];
    for (const [slug, sha] of Object.entries(herbs)) { const s = S[slug]; if (s && s.sha !== sha) jobs.push(async () => { const data = await db.blob(sha); s.sha = sha; applyStoreDoc(slug, data); }); }
    for (const slug of ORDER) { const s = S[slug], sha = drafts[slug]; if (sha !== s.draftSha) jobs.push(async () => { s.draft = sha ? await db.blob(sha) : null; s.draftSha = sha; if (current === slug && !s.dirty && !document.activeElement?.closest?.("textarea, input")) renderHerb(slug); }); }
    let next = 0; const worker = async () => { while (next < jobs.length) await jobs[next++](); };
    await Promise.all(Array.from({ length: 8 }, worker));
    db.forget(new Set([...Object.values(herbs), ...Object.values(drafts)]));
    lastSync = Date.now(); paintNav();
    $("store-note").textContent = "Each save is a commit to the saves repository.";
  } catch (e) { $("store-note").textContent = e && e.code === "unauthorized" ? "GitHub no longer accepts this browser's key. Remove it and paste a new one." : "The saves repository stopped answering (" + (e && e.code || "error") + "). Unsaved edits stay in this browser."; }
  finally { syncing = false; }
}

// The password. The key may be published beside this page as key.json, locked
// with a password: PBKDF2-SHA256 stretches the password into an AES-GCM key.
// The file is public, so a guesser is limited only by the stretch and by the
// password's length, which is why a short one is refused when it is set.
const LOCK_ITER = 600000, LOCK_MIN = 16;
const b64 = u => btoa(String.fromCharCode(...new Uint8Array(u)));
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function lockKey(password, salt, iter) {
  const raw = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations: iter }, raw, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
async function lockToken(token, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await lockKey(password, salt, LOCK_ITER), new TextEncoder().encode(token));
  return { v: 1, kdf: "PBKDF2-SHA256", iter: LOCK_ITER, salt: b64(salt), iv: b64(iv), ct: b64(ct) };
}
// Throws when the password is not the one the key was locked with.
async function unlockToken(locked, password) {
  if (!locked || locked.v !== 1 || !(locked.iter >= LOCK_ITER)) throw new Error("unreadable");
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(locked.iv) }, await lockKey(password, unb64(locked.salt), locked.iter), unb64(locked.ct));
  return new TextDecoder().decode(pt);
}
async function publishedLock() {
  try { const r = await fetch("key.json", { cache: "no-store" }); if (!r.ok) return null; const j = await r.json(); return j && j.v === 1 && j.ct ? j : null; } catch { return null; }
}
const looksLikeToken = s => /^(github_pat_|gh[pousr]_)/.test(s);

// The door. Nothing is fetched and nothing is shown until GitHub accepts the key.
async function askForKey(message) {
  $("app").hidden = true; $("gate").hidden = false; $("gate-err").textContent = message || "";
  const input = $("gate-token"), open = $("gate-open");
  const locked = await publishedLock();
  if (locked) {
    $("gate-say").textContent = "Type the password. It unlocks the key to the saves, which is then kept in this browser and sent to GitHub and nowhere else. The access token itself opens the bench too.";
    $("gate-label").textContent = "Password";
  }
  const refused = "GitHub did not accept that token for the saves repository. Check that it is the whole token and that it covers that repository.";
  const go = async () => {
    const typed = locked ? input.value : input.value.trim(); if (!typed) return;
    open.disabled = true;
    let token = typed.trim(), viaPassword = false;
    if (locked && !looksLikeToken(token)) {
      $("gate-err").textContent = "Unlocking.";
      try { token = await unlockToken(locked, typed); viaPassword = true; }
      catch { open.disabled = false; $("gate-err").textContent = "That is not the password."; return; }
    }
    $("gate-err").textContent = "Asking GitHub.";
    try { await makeStore(token).check(); try { localStorage.setItem(TOKEN_KEY, token); } catch {} input.value = ""; location.reload(); }
    catch (e) { open.disabled = false; $("gate-err").textContent = e && e.code === "offline" ? "GitHub could not be reached. Check the connection and try again." : viaPassword ? "The password is right, but GitHub no longer accepts the key it unlocks. Paste a new access token, then set the password again." : refused; }
  };
  open.onclick = go; input.onkeydown = e => { if (e.key === "Enter") go(); };
  input.focus();
}

// Locking the key this browser holds. The result is shown, never sent: this
// page cannot write to its own repository, so whoever publishes the page
// commits it as key.json.
function setPassword(token) {
  const a = $("lock-a"), b = $("lock-b"), err = $("lock-err");
  $("app").hidden = true; $("lock").hidden = false; $("lock-done").hidden = true; a.value = b.value = ""; err.textContent = ""; a.focus();
  $("lock-back").onclick = () => { a.value = b.value = ""; $("lock-out").value = ""; $("lock").hidden = true; $("app").hidden = false; };
  $("lock-make").onclick = async () => {
    $("lock-done").hidden = true;
    if (a.value.length < LOCK_MIN) { err.textContent = "That is " + a.value.length + " characters. The password needs " + LOCK_MIN + " or more."; return; }
    if (a.value !== b.value) { err.textContent = "The two do not match."; return; }
    err.textContent = "Locking.";
    try { $("lock-out").value = JSON.stringify(await lockToken(token, a.value)); a.value = b.value = ""; err.textContent = ""; $("lock-done").hidden = false; $("lock-out").select(); }
    catch { err.textContent = "This browser could not lock the key."; }
  };
  $("lock-copy").onclick = async () => { try { await navigator.clipboard.writeText($("lock-out").value); $("lock-copy").textContent = "Copied"; } catch { $("lock-out").select(); } };
}

async function start() {
  let token = null; try { token = localStorage.getItem(TOKEN_KEY); } catch {}
  if (!token) return askForKey();
  db = makeStore(token);
  let seed;
  try { seed = await db.json("seed.json"); }
  catch (e) {
    if (e && (e.code === "unauthorized" || e.code === "not_found" || e.code === "refused")) { try { localStorage.removeItem(TOKEN_KEY); } catch {} db = null; return askForKey("GitHub no longer accepts the key this browser held. Paste a new one."); }
    $("app").hidden = false; $("empty").textContent = "The herb data could not be loaded (" + (e && e.code || "error") + "). Reload the page."; return;
  }
  $("app").hidden = false;
  try { useGate(await db.json("gate.json")); } catch {}
  seed.sort((a, b) => a.name.localeCompare(b.name));
  ORDER = seed.map(d => d.slug);
  for (const d of seed) {
    const local = lsGet(d.slug);
    S[d.slug] = { seed: d, doc: d, edit: local && local.edit ? local.edit : editable(d), dirty: false, cites: undefined, fromStore: false, sha: null, draft: null, draftSha: undefined, base: local && local.base ? local.base : null, newer: false, armed: false, overwrite: false };
    S[d.slug].dirty = local && local.edit ? !same(local.edit, editable(d)) : false;
    if (local && !S[d.slug].dirty) lsSet(d.slug, null);
    if (!S[d.slug].dirty) S[d.slug].base = fp(d);
  }
  buildNav();
  $("find").addEventListener("input", paintNav);
  $("shelf-first").addEventListener("click", () => showShelf("first"));
  $("shelf-next").addEventListener("click", () => showShelf("next"));
  $("shelf-batch").addEventListener("click", () => showShelf("batch"));
  try { useBatch(await db.json("batch.json")); } catch { useBatch(null); }
  try { PUBLISHED = await db.json("published.json"); } catch { PUBLISHED = {}; }
  try { const kept = localStorage.getItem("mb2:shelf"); if (kept === "next" || (kept === "batch" && BATCH.size)) shelf = kept; } catch {}
  $("save-all").addEventListener("click", saveAll);
  $("backup").addEventListener("click", backup);
  $("nav-toggle").addEventListener("click", () => { const open = $("app").classList.toggle("nav-open"); $("nav-toggle").setAttribute("aria-expanded", String(open)); });
  window.addEventListener("beforeunload", e => { if (ORDER.some(sl => S[sl].dirty)) { e.preventDefault(); e.returnValue = ""; } });
  document.addEventListener("keydown", e => { if ((e.ctrlKey || e.metaKey) && e.key === "s") { e.preventDefault(); if (current && S[current].dirty) save(current); } });
  const hash = (location.hash || "").slice(1);
  select(S[hash] ? hash : (ORDER.find(sl => onShelf(sl, shelf)) || ORDER[0]));
  showShelf(onShelf(current, shelf) ? shelf : shelfOf(current));
  paintNav();

  $("set-password").addEventListener("click", () => setPassword(token));
  $("forget").addEventListener("click", () => {
    if (ORDER.some(sl => S[sl].dirty)) { $("store-note").textContent = "Save or discard your unsaved edits first, then remove the key."; return; }
    try { localStorage.removeItem(TOKEN_KEY); } catch {} db.forget(new Set()); location.reload();
  });
  await sync();
  if (current) renderHerb(current);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && Date.now() - lastSync > 60000) sync(); });
}
start();
