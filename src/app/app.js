// Quire's one page: the library (books kept on this device) and the reader.
// #book=<id> shows a book, #url=<address> downloads one (from the link menu),
// no hash shows the library.

import { openBook, BookError } from "../lib/epub.js";
import { parseChapter, bodyOf, textNodes, findIn } from "../lib/chapter.js";
import { Reader, themeColors } from "../lib/reader.js";
import * as store from "../lib/store.js";
import { wireSupportLinks, maybeShowMilestone } from "../shared/support.js";
import { renderMoreAddons } from "../shared/more-addons.js";

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

const state = {
  settings: store.DEFAULTS,
  book: null, // the open Book
  rec: null, // its record
  saveTimer: 0,
  search: { token: 0, hits: [], query: "" },
  android: false,
  coverUrls: [],
  importing: false,
};

const reader = new Reader($("page"), {
  onChange: (loc, kind) => onMove(loc, kind),
  onLink: (t) => onLink(t),
  onKey: (e) => onKey(e),
  onTap: (zone) => onTap(zone),
  onEnd: () => toast("The end of the book."),
  onDrag: (e) => onDragOver(e),
  onDrop: (e) => onDrop(e),
});

// ------------------------------------------------------------------- util

const ERRORS = {
  notepub: "This file is not an EPUB book.",
  drm: "This book is protected with DRM, so Quire can't open it. Quire reads DRM-free EPUB files, such as those from Project Gutenberg, Standard Ebooks and shops that sell without DRM.",
  damaged: "This EPUB file is damaged and could not be read.",
  empty: "This EPUB file has nothing to read in it.",
  toolarge: "This EPUB file holds a part that is too large to open.",
  quota: "There is not enough space on this device to keep this book.",
  missing: "The file of this book is no longer kept on this device. Open the EPUB file again to keep reading where you left off.",
};

function errorText(e) {
  if (e instanceof BookError) return ERRORS[e.code] || ERRORS.damaged;
  if (e && (e.name === "QuotaExceededError" || /quota/i.test(String(e)))) return ERRORS.quota;
  return ERRORS.damaged;
}

function message(text, kind = "", action = null) {
  const m = $("libMsg");
  m.replaceChildren(document.createTextNode(text));
  m.className = "note" + (kind ? " " + kind : "");
  if (action) {
    const b = el("button", "btn", action.label);
    b.type = "button";
    b.addEventListener("click", action.run);
    m.append(b);
  }
  m.hidden = !text;
}

let toastTimer = 0;
function toast(text, ms = 2600) {
  const t = $("toast");
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

function fmtSize(n) {
  if (n < 1024 * 1024) return Math.max(1, Math.round(n / 1024)) + " KB";
  return (n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0) + " MB";
}

function hue(s) {
  let h = 0;
  for (const c of s) h = (h * 31 + c.codePointAt(0)) % 360;
  return h;
}

function author(rec) {
  return (rec.creators || []).join(", ");
}

// ----------------------------------------------------------------- import

async function makeCover(book) {
  const blob = await book.coverBlob();
  if (!blob) return null;
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const w = 300;
    const ratio = img.naturalHeight && img.naturalWidth ? img.naturalHeight / img.naturalWidth : 1.5;
    const c = document.createElement("canvas");
    c.width = w;
    c.height = Math.round(w * Math.min(2.2, Math.max(0.6, ratio)));
    const g = c.getContext("2d");
    g.fillStyle = "#fff";
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(img, 0, 0, c.width, c.height);
    return await new Promise((r) => c.toBlob(r, "image/jpeg", 0.85));
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Keep a file in the library. Returns the record, or throws BookError. */
async function addFile(file, name = "") {
  const blob = file.slice(0, file.size, "application/epub+zip");
  const book = await openBook(blob);
  try {
    const id = await store.bookId(blob);
    const old = await store.getBook(id);
    const cover = await makeCover(book);
    await store.putFile(id, blob, cover);
    const rec = {
      ...(old || { addedAt: Date.now(), openedAt: 0, pos: null, progress: 0 }),
      id,
      title: book.meta.title || (name || file.name || "Untitled").replace(/\.epub$/i, ""),
      creators: book.meta.creators,
      language: book.meta.language,
      fileName: name || file.name || "",
      size: blob.size,
      hasCover: !!cover,
    };
    await store.saveBook(rec);
    return rec;
  } finally {
    book.close();
  }
}

async function importFiles(list) {
  const files = [...list].filter((f) => f && f.size >= 0);
  if (!files.length || state.importing) return;
  state.importing = true;
  let last = null;
  const failed = [];
  try {
    for (const f of files) {
      message(`Opening ${f.name || "the book"}...`);
      try {
        last = await addFile(f);
      } catch (e) {
        failed.push([f.name, errorText(e)]);
      }
    }
  } finally {
    state.importing = false;
  }
  if (failed.length) {
    message(failed.length === 1 && files.length === 1 ? failed[0][1] : failed.map(([n, t]) => `${n}: ${t}`).join(" "), "bad");
  } else {
    message("");
  }
  if (files.length === 1 && last) {
    location.hash = "book=" + last.id;
  } else {
    if (last && !failed.length) message(`Added ${files.length} books to your library.`, "ok");
    if (currentView() === "library") renderLibrary();
    else location.hash = "";
  }
}

// ------------------------------------------------------------ open a link

function originPattern(url) {
  const u = new URL(url);
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("scheme");
  return `*://${u.hostname}/*`;
}

function nameFromResponse(res, url) {
  const cd = res.headers.get("content-disposition") || "";
  const m = /filename\*=(?:UTF-8'')?([^;]+)|filename="?([^";]+)"?/i.exec(cd);
  if (m) {
    try {
      return decodeURIComponent((m[1] || m[2]).trim());
    } catch {
      return (m[1] || m[2]).trim();
    }
  }
  const last = new URL(res.url || url).pathname.split("/").pop() || "book.epub";
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

async function downloadBook(url) {
  let pattern;
  try {
    pattern = originPattern(url);
  } catch {
    message("Quire can open links that start with https:// or http://.", "bad");
    return;
  }
  const host = new URL(url).hostname;
  if (!(await browser.permissions.contains({ origins: [pattern] }))) {
    message(`Quire needs your permission to download from ${host}.`, "warn", {
      label: "Allow and open",
      run: () => {
        browser.permissions.request({ origins: [pattern] }).then((ok) => {
          if (ok) downloadBook(url);
        }, () => {});
      },
    });
    return;
  }
  message(`Downloading from ${host}...`);
  let res;
  try {
    res = await fetch(url, { credentials: "include", redirect: "follow" });
  } catch {
    message(`Could not download the book from ${host}. If the link sends you on to another site, download the file and open it in Quire instead.`, "bad");
    return;
  }
  if (!res.ok) {
    message(`${host} answered "${res.status} ${res.statusText}" instead of sending the book.`, "bad");
    return;
  }
  const type = (res.headers.get("content-type") || "").toLowerCase();
  if (type.startsWith("text/html")) {
    message("That link leads to a web page, not to an EPUB file.", "bad");
    return;
  }
  const blob = await res.blob();
  const name = nameFromResponse(res, url);
  await importFiles([new File([blob], name, { type: "application/epub+zip" })]);
}

async function renderSites() {
  const { origins } = await browser.permissions.getAll();
  const list = $("siteList");
  const items = (origins || []).filter((o) => /^\*:\/\/[^*]/.test(o)).map((o) => {
    const host = o.replace(/^\*:\/\//, "").replace(/\/\*$/, "");
    const li = el("li", "", host);
    const b = el("button", "", "\u00d7");
    b.type = "button";
    b.title = `Stop letting Quire download from ${host}`;
    b.setAttribute("aria-label", b.title);
    b.addEventListener("click", async () => {
      await browser.permissions.remove({ origins: [o] }).catch(() => {});
      renderSites();
    });
    li.append(b);
    return li;
  });
  list.replaceChildren(...items);
  $("sites").hidden = !items.length;
}

// ---------------------------------------------------------------- library

function currentView() {
  return document.body.dataset.view;
}

async function renderLibrary() {
  const [books, files] = await Promise.all([store.allBooks(), store.covers().catch(() => new Map())]);
  for (const u of state.coverUrls) URL.revokeObjectURL(u);
  state.coverUrls = [];
  const sort = $("sortBy").value;
  const key = {
    opened: (b) => -(b.openedAt || b.addedAt || 0),
    added: (b) => -(b.addedAt || 0),
    title: (b) => (b.title || "").toLocaleLowerCase(),
    author: (b) => (author(b) || "\uffff").toLocaleLowerCase(),
  }[sort] || ((b) => -(b.openedAt || 0));
  books.sort((a, b) => {
    const x = key(a);
    const y = key(b);
    if (typeof x === "number") return x - y || (a.title || "").localeCompare(b.title || "");
    return x.localeCompare(y) || (a.title || "").localeCompare(b.title || "");
  });
  const ul = $("books");
  ul.replaceChildren(...books.map((b) => bookCard(b, files.get(b.id))));
  const size = [...files.values()].reduce((n, f) => n + (f.size || 0), 0);
  $("libStats").textContent = books.length ? `${books.length} ${books.length === 1 ? "book" : "books"}, ${fmtSize(size)} on this device` : "";
  $("shelf").hidden = !books.length;
  $("intro").hidden = !!books.length;
  document.body.dataset.ready = "1";
}

function bookCard(b, file) {
  const li = el("li", "book");
  li.dataset.id = b.id;
  const gone = !file;
  if (gone) li.classList.add("gone");
  const open = el("button", "book-open");
  open.type = "button";
  open.title = gone ? "Open the EPUB file again to keep reading" : `Read ${b.title}`;
  const cover = el("div", "cover");
  if (file && file.cover) {
    const u = URL.createObjectURL(file.cover);
    state.coverUrls.push(u);
    const img = el("img");
    img.src = u;
    img.alt = "";
    cover.append(img);
  } else {
    const ph = el("div", "ph");
    const h = hue(b.title || b.id);
    ph.style.setProperty("--c1", `hsl(${h} 42% 42%)`);
    ph.style.setProperty("--c2", `hsl(${(h + 30) % 360} 45% 24%)`);
    ph.append(el("span", "", b.title || "Untitled"), el("small", "", author(b)));
    cover.append(ph);
  }
  if (gone) cover.append(el("span", "badge", "Open file again"));
  else if (!b.openedAt) cover.append(el("span", "badge", "New"));
  open.append(cover, el("span", "book-title", b.title || "Untitled"), el("span", "book-author", author(b)));
  open.addEventListener("click", () => {
    if (gone) $("file").click();
    else location.hash = "book=" + b.id;
  });
  const meta = el("div", "book-meta");
  const pct = Math.round((b.progress || 0) * 100);
  if (b.openedAt) {
    const bar = el("div", "bar");
    const fill = el("i");
    fill.style.width = pct + "%";
    bar.append(fill);
    meta.append(bar, el("span", "pct", pct + "%"));
  }
  const rm = el("button", "remove", "Remove");
  rm.type = "button";
  rm.title = "Remove this book and your place in it from Quire";
  rm.addEventListener("click", async () => {
    if (!rm.classList.contains("armed")) {
      rm.classList.add("armed");
      rm.textContent = "Remove?";
      setTimeout(() => {
        rm.classList.remove("armed");
        rm.textContent = "Remove";
      }, 4000);
      return;
    }
    await store.removeBook(b.id);
    toast(`Removed "${b.title}".`);
    renderLibrary();
  });
  meta.append(rm);
  li.append(open, meta);
  return li;
}

// ------------------------------------------------------------------ reader

async function showBook(id) {
  const rec = await store.getBook(id);
  const file = rec && (await store.getFile(id).catch(() => null));
  if (!rec || !file || !file.blob) {
    showView("library");
    await renderLibrary();
    message(rec ? ERRORS.missing : "That book is not in your library.", "warn", rec ? { label: "Open file", run: () => $("file").click() } : null);
    history.replaceState(null, "", location.pathname);
    return;
  }
  showView("reader");
  $("loading").hidden = false;
  closePanels();
  let book;
  try {
    book = await openBook(file.blob);
  } catch (e) {
    showView("library");
    await renderLibrary();
    message(errorText(e), "bad");
    history.replaceState(null, "", location.pathname);
    return;
  }
  if (state.book) state.book.close();
  state.book = book;
  state.rec = rec;
  state.search = { token: state.search.token + 1, hits: [], query: "" };
  $("q").value = "";
  $("results").replaceChildren();
  $("searchInfo").textContent = "";
  document.title = (rec.title || "Book") + " - Quire";
  $("bookTitle").textContent = rec.title || "Untitled";
  renderToc();
  renderInfo(file);
  try {
    await reader.open(book, state.settings, rec.pos);
  } catch {
    showView("library");
    message(ERRORS.damaged, "bad");
    return;
  }
  $("loading").hidden = true;
  rec.openedAt = Date.now();
  await store.saveBook(rec);
  document.body.dataset.ready = "1";
  $("page").focus();
}

function closeBook() {
  flushSave();
  reader.close();
  if (state.book) state.book.close();
  state.book = null;
  state.rec = null;
  document.title = "Quire";
}

function onMove(loc, kind) {
  if (!loc || !state.book) return;
  const b = state.book;
  const pct = Math.round(loc.progress * 100);
  const where = b.spine[loc.spine];
  let text;
  if (where.fixed || where.type.startsWith("image/")) text = `${loc.spine + 1} of ${b.spine.length} \u00b7 ${pct}%`;
  else if (state.settings.layout === "scroll") text = `${pct}% of the book`;
  else text = `Page ${loc.page + 1} of ${loc.pages} \u00b7 ${pct}%`;
  $("where").textContent = text;
  $("where").dataset.page = String(loc.page);
  if (!scrubbing) $("scrub").value = String(Math.round(loc.progress * 1000));
  $("backLinkBtn").hidden = !reader.history.length;
  const cur = currentToc(loc);
  $("chapTitle").textContent = cur ? cur.label : "";
  markToc(cur);
  if (kind === "page") countPage();
  state.rec.pos = { spine: loc.spine, path: loc.path, offset: loc.offset, frac: loc.frac };
  state.rec.progress = loc.progress;
  if (loc.atEnd) state.rec.finished = true;
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(flushSave, 400);
}

function flushSave() {
  clearTimeout(state.saveTimer);
  if (state.rec) store.saveBook({ ...state.rec }).catch(() => {});
}

let pageCount = null;
async function countPage() {
  if (pageCount === null) pageCount = (await browser.storage.local.get("pagesTurned")).pagesTurned || 0;
  pageCount++;
  if (pageCount % 10 === 0) browser.storage.local.set({ pagesTurned: pageCount });
}

function onLink(t) {
  if (t.external) {
    browser.tabs.create({ url: t.external }).catch(() => toast("Could not open that link."));
  } else if (t.missing) {
    toast("That link points to a part this book doesn't have.");
  }
}

function onTap(zone) {
  if (zone === "middle") closePanels();
}

// ------------------------------------------------------------------- TOC

function renderToc() {
  const b = state.book;
  const make = (list) => {
    const ol = el("ol");
    for (const e of list) {
      const li = el("li");
      const a = el("a", e.spine < 0 ? "none" : "", e.label);
      if (e.spine >= 0) {
        a.href = "#";
        a.addEventListener("click", async (ev) => {
          ev.preventDefault();
          if (state.android || window.innerWidth < 800) closePanels();
          await reader.display(e.spine, e.hash ? { hash: e.hash } : { page: 0 });
          $("page").focus();
        });
      }
      e.el = a;
      li.append(a);
      if (e.children.length) li.append(make(e.children));
      ol.append(li);
    }
    return ol;
  };
  const tree = make(b.toc);
  $("tocList").replaceChildren(...tree.childNodes);
}

function renderInfo(file) {
  const r = state.rec;
  const box = $("bookInfo");
  box.replaceChildren();
  if (file && file.cover) {
    const img = el("img");
    const u = URL.createObjectURL(file.cover);
    img.src = u;
    img.alt = "";
    img.addEventListener("load", () => URL.revokeObjectURL(u), { once: true });
    box.append(img);
  }
  const txt = el("div");
  txt.append(el("b", "", r.title || "Untitled"), el("span", "", author(r)));
  const m = state.book.meta;
  if (m.publisher) txt.append(el("div", "fine", m.publisher));
  box.append(txt);
}

function currentToc(loc) {
  const b = state.book;
  let cur = null;
  for (const e of b.flatToc) {
    if (e.spine < 0) continue;
    if (e.spine < loc.spine) cur = e;
    else if (e.spine === loc.spine) {
      if (!e.hash) cur = e;
      else {
        const p = reader.pageOfHash(e.hash);
        const here = state.settings.layout === "scroll" ? Math.floor((reader.currentY() + 2) / reader.geom.h) : loc.page;
        if (p <= here) cur = e;
      }
    }
  }
  return cur;
}

function markToc(cur) {
  for (const a of $("tocList").querySelectorAll("a.current")) a.classList.remove("current");
  if (cur && cur.el) cur.el.classList.add("current");
}

// ----------------------------------------------------------------- search

async function runSearch(query) {
  const b = state.book;
  const token = ++state.search.token;
  const q = query.trim();
  state.search.query = q;
  state.search.hits = [];
  const out = $("results");
  out.replaceChildren();
  if (q.length < 2) {
    $("searchInfo").textContent = q ? "Type at least two letters." : "";
    return;
  }
  $("searchInfo").textContent = "Searching...";
  let total = 0;
  const MAX = 500;
  for (const s of b.spine) {
    if (token !== state.search.token) return;
    if (s.type.startsWith("image/")) continue;
    let hits = [];
    try {
      const doc = parseChapter(await b.text(s.path), s.path, s.type);
      hits = findIn(textNodes(bodyOf(doc)), q, MAX - total);
    } catch {
      hits = [];
    }
    if (token !== state.search.token) return;
    if (!hits.length) continue;
    const label = chapterLabel(s.index);
    out.append(el("li", "group", label));
    for (const h of hits) {
      h.spine = s.index;
      h.all = hits;
      state.search.hits.push(h);
      const li = el("li");
      const a = el("a");
      a.href = "#";
      a.append(document.createTextNode(h.before), el("mark", "", h.match), document.createTextNode(h.after));
      a.addEventListener("click", async (ev) => {
        ev.preventDefault();
        for (const c of out.querySelectorAll("a.current")) c.classList.remove("current");
        a.classList.add("current");
        if (state.android || window.innerWidth < 800) closePanels();
        await reader.display(h.spine, { hit: h, hits: h.all });
      });
      li.append(a);
      out.append(li);
    }
    total += hits.length;
    $("searchInfo").textContent = `${total}${total >= MAX ? "+" : ""} found so far...`;
    if (total >= MAX) break;
  }
  if (token !== state.search.token) return;
  $("searchInfo").textContent = total ? `${total >= MAX ? "More than " + MAX : total} ${total === 1 ? "match" : "matches"}` : "Not found in this book.";
}

function chapterLabel(i) {
  const b = state.book;
  let label = "";
  for (const e of b.flatToc) {
    if (e.spine >= 0 && e.spine <= i) label = e.label;
  }
  return label || `Part ${i + 1}`;
}

// ---------------------------------------------------------------- display

function showDisplay() {
  const s = state.settings;
  for (const seg of document.querySelectorAll(".seg[data-setting]")) {
    for (const b of seg.querySelectorAll("button")) b.setAttribute("aria-pressed", String(s[seg.dataset.setting] === b.dataset.value));
  }
  $("sizeOut").textContent = s.size + "%";
  $("sizeDown").disabled = s.size <= store.SIZES[0];
  $("sizeUp").disabled = s.size >= store.SIZES[store.SIZES.length - 1];
  $("lineHeight").value = String(s.lineHeight);
  $("spread").checked = s.spread;
  $("bookStyles").checked = s.bookStyles;
  $("reader").dataset.theme = s.theme;
  const t = themeColors(s.theme);
  document.querySelector('meta[name="viewport"]').setAttribute("content", "width=device-width, initial-scale=1");
  $("page").style.background = t.bg;
}

let settingsQueue = Promise.resolve();

/** Change settings at once (so a second key press builds on the first), then save and lay out in order. */
function setSetting(patch) {
  state.settings = store.cleanSettings({ ...state.settings, ...patch });
  showDisplay();
  const next = state.settings;
  settingsQueue = settingsQueue.then(async () => {
    await store.saveSettings(next);
    if (state.book && next === state.settings) await reader.applySettings(next);
  }).catch(() => {});
  return settingsQueue;
}

function stepSize(dir) {
  const i = store.SIZES.indexOf(state.settings.size);
  const n = store.SIZES[Math.max(0, Math.min(store.SIZES.length - 1, i + dir))];
  if (n !== state.settings.size) setSetting({ size: n });
}

// ----------------------------------------------------------------- panels

const PANELS = { toc: ["tocPanel", "tocBtn"], search: ["searchPanel", "searchBtn"], display: ["displayPanel", "displayBtn"] };

function togglePanel(name, force) {
  const [pid, bid] = PANELS[name];
  const open = force ?? $(pid).hidden;
  closePanels();
  if (!open) return;
  $(pid).hidden = false;
  $(bid).setAttribute("aria-expanded", "true");
  if (name === "search") setTimeout(() => $("q").focus(), 0);
  if (name === "toc") {
    const cur = $("tocList").querySelector("a.current");
    if (cur) cur.scrollIntoView({ block: "center" });
  }
}

function closePanels() {
  for (const [pid, bid] of Object.values(PANELS)) {
    $(pid).hidden = true;
    $(bid).setAttribute("aria-expanded", "false");
  }
}

function anyPanel() {
  return Object.values(PANELS).some(([pid]) => !$(pid).hidden);
}

// --------------------------------------------------------------- keyboard

function onKey(e) {
  if (currentView() !== "reader" || !state.book) return;
  const t = e.target;
  const typing = t && (t.closest ? t.closest("input, select, textarea, [contenteditable]") : null);
  if (e.key === "Escape") {
    if (anyPanel()) {
      closePanels();
      $("page").focus();
      e.preventDefault();
    }
    return;
  }
  if (typing || e.altKey || e.ctrlKey || e.metaKey) return;
  const rtl = !!state.book.rtl;
  const scroll = state.settings.layout === "scroll";
  let handled = true;
  switch (e.key) {
    case "ArrowRight": rtl ? reader.prev() : reader.next(); break;
    case "ArrowLeft": rtl ? reader.next() : reader.prev(); break;
    case "ArrowDown": if (scroll) handled = false; else reader.next(); break;
    case "ArrowUp": if (scroll) handled = false; else reader.prev(); break;
    case "PageDown": reader.next(); break;
    case "PageUp": reader.prev(); break;
    case " ": e.shiftKey ? reader.prev() : reader.next(); break;
    case "Home": reader.chapterStart(); break;
    case "End": reader.chapterEnd(); break;
    case "]": reader.nextChapter(); break;
    case "[": reader.prevChapter(); break;
    case "t": case "T": togglePanel("toc"); break;
    case "/": togglePanel("search", true); break;
    case "a": case "A": togglePanel("display"); break;
    case "+": case "=": stepSize(1); break;
    case "-": case "_": stepSize(-1); break;
    case "f": case "F": toggleFull(); break;
    case "Backspace": if (reader.history.length) reader.back(); else handled = false; break;
    default: handled = false;
  }
  if (handled) e.preventDefault();
}

function toggleFull() {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else document.documentElement.requestFullscreen().catch(() => {});
}

// ---------------------------------------------------------- drag and drop

function hasFiles(e) {
  return e.dataTransfer && [...e.dataTransfer.types].includes("Files");
}

let dragTimer = 0;
function onDragOver(e) {
  if (!hasFiles(e)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = "copy";
  $("dropOverlay").hidden = false;
  clearTimeout(dragTimer);
  dragTimer = setTimeout(() => { $("dropOverlay").hidden = true; }, 300);
}

function onDrop(e) {
  if (!hasFiles(e)) return;
  e.preventDefault();
  $("dropOverlay").hidden = true;
  importFiles(e.dataTransfer.files);
}

// ----------------------------------------------------------------- routing

function showView(v) {
  document.body.dataset.view = v;
  $("library").hidden = v !== "library";
  $("reader").hidden = v !== "reader";
}

async function route() {
  const h = new URLSearchParams(location.hash.slice(1));
  document.body.dataset.ready = "0";
  if (h.get("book")) {
    if (state.rec && state.rec.id === h.get("book") && currentView() === "reader") {
      document.body.dataset.ready = "1";
      return;
    }
    closeBook();
    await showBook(h.get("book"));
    return;
  }
  closeBook();
  showView("library");
  await renderLibrary();
  renderSites();
  const url = h.get("url");
  if (url) {
    history.replaceState(null, "", location.pathname);
    await downloadBook(url);
  }
  showMilestone();
}

async function showMilestone() {
  const n = pageCount ?? ((await browser.storage.local.get("pagesTurned")).pagesTurned || 0);
  maybeShowMilestone($("supportCard"), n, [500, 5000, 25000], (m) => `You've turned ${m.toLocaleString("en")} pages with Quire.`);
}

let scrubbing = false;

function wire() {
  $("openBtn").addEventListener("click", () => $("file").click());
  $("introOpen").addEventListener("click", () => $("file").click());
  $("file").addEventListener("change", (e) => {
    const files = [...e.target.files];
    e.target.value = "";
    importFiles(files);
  });
  $("sortBy").addEventListener("change", () => {
    browser.storage.local.set({ sortBy: $("sortBy").value });
    renderLibrary();
  });
  $("linkForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const url = $("linkUrl").value.trim();
    let pattern;
    try {
      pattern = originPattern(url);
    } catch {
      message("Quire can open links that start with https:// or http://.", "bad");
      return;
    }
    // Asked here, inside the click, so Firefox shows its prompt.
    browser.permissions.request({ origins: [pattern] }).then((ok) => {
      if (ok) {
        renderSites();
        downloadBook(url);
      } else {
        message(`Quire can't download from ${new URL(url).hostname} without your permission.`, "warn");
      }
    }, () => downloadBook(url));
  });

  $("backBtn").addEventListener("click", () => { location.hash = ""; });
  $("tocBtn").addEventListener("click", () => togglePanel("toc"));
  $("searchBtn").addEventListener("click", () => togglePanel("search"));
  $("displayBtn").addEventListener("click", () => togglePanel("display"));
  $("fullBtn").addEventListener("click", toggleFull);
  for (const b of document.querySelectorAll("[data-close]")) b.addEventListener("click", () => { closePanels(); $("page").focus(); });
  $("prevBtn").addEventListener("click", () => (state.book && state.book.rtl ? reader.next() : reader.prev()));
  $("nextBtn").addEventListener("click", () => (state.book && state.book.rtl ? reader.prev() : reader.next()));
  $("backLinkBtn").addEventListener("click", () => reader.back());
  const scrub = $("scrub");
  scrub.addEventListener("input", () => { scrubbing = true; });
  scrub.addEventListener("change", async () => {
    scrubbing = false;
    if (state.book) await reader.goToFraction(Number(scrub.value) / 1000);
  });
  $("searchForm").addEventListener("submit", (e) => {
    e.preventDefault();
    runSearch($("q").value);
  });
  for (const seg of document.querySelectorAll(".seg[data-setting]")) {
    for (const b of seg.querySelectorAll("button")) {
      b.addEventListener("click", () => setSetting({ [seg.dataset.setting]: b.dataset.value }));
    }
  }
  $("sizeDown").addEventListener("click", () => stepSize(-1));
  $("sizeUp").addEventListener("click", () => stepSize(1));
  $("lineHeight").addEventListener("change", () => setSetting({ lineHeight: Number($("lineHeight").value) }));
  $("spread").addEventListener("change", () => setSetting({ spread: $("spread").checked }));
  $("bookStyles").addEventListener("change", () => setSetting({ bookStyles: $("bookStyles").checked }));
  $("resetDisplay").addEventListener("click", () => setSetting({ ...store.DEFAULTS }));

  document.addEventListener("keydown", onKey);
  document.addEventListener("dragover", onDragOver);
  document.addEventListener("drop", onDrop);
  window.addEventListener("hashchange", route);
  window.addEventListener("pagehide", flushSave);
  document.addEventListener("visibilitychange", () => { if (document.hidden) flushSave(); });
  document.addEventListener("click", (e) => {
    // A click outside an open popover closes it.
    const pop = $("displayPanel");
    if (!pop.hidden && !pop.contains(e.target) && !$("displayBtn").contains(e.target)) {
      pop.hidden = true;
      $("displayBtn").setAttribute("aria-expanded", "false");
    }
  });
}

async function init() {
  try {
    state.android = (await browser.runtime.getPlatformInfo()).os === "android";
  } catch {
    state.android = false;
  }
  if (state.android) document.documentElement.classList.add("android");
  state.settings = await store.loadSettings();
  const { sortBy } = await browser.storage.local.get("sortBy");
  if (sortBy) $("sortBy").value = sortBy;
  showDisplay();
  wireSupportLinks();
  renderMoreAddons($("moreAddons"));
  wire();
  await route();
}

init();
