// Where the library lives, all on this device:
//   storage.local  "book:<id>"  title, author, where you are, when you last read it
//                  "settings"   how books are shown
//   IndexedDB "quire", store "files": the EPUB file itself and a small cover picture
// A book's id is the start of the SHA-256 of its file, so opening the same file
// again finds its place, even after its stored copy was removed.

const DB = "quire";
const STORE = "files";

let dbPromise = null;

function db() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: "id" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    dbPromise.catch(() => { dbPromise = null; });
  }
  return dbPromise;
}

function tx(mode, fn) {
  return db().then((d) => new Promise((resolve, reject) => {
    const t = d.transaction(STORE, mode);
    const s = t.objectStore(STORE);
    let out;
    const req = fn(s);
    if (req) req.onsuccess = () => { out = req.result; };
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error("aborted"));
  }));
}

export function putFile(id, blob, cover) {
  return tx("readwrite", (s) => s.put({ id, blob, cover: cover || null }));
}

export function getFile(id) {
  return tx("readonly", (s) => s.get(id));
}

export function deleteFile(id) {
  return tx("readwrite", (s) => s.delete(id));
}

export function fileIds() {
  return tx("readonly", (s) => s.getAllKeys());
}

export async function covers() {
  const map = new Map();
  await db().then((d) => new Promise((resolve, reject) => {
    const t = d.transaction(STORE, "readonly");
    const req = t.objectStore(STORE).openCursor();
    req.onsuccess = () => {
      const c = req.result;
      if (!c) return;
      map.set(c.value.id, { cover: c.value.cover, size: c.value.blob ? c.value.blob.size : 0 });
      c.continue();
    };
    t.oncomplete = resolve;
    t.onerror = () => reject(t.error);
  }));
  return map;
}

export async function bookId(blob) {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()));
  return [...hash.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ------------------------------------------------------------ book records

const KEY = "book:";

export async function allBooks() {
  const all = await browser.storage.local.get(null);
  return Object.keys(all).filter((k) => k.startsWith(KEY)).map((k) => all[k]).filter((b) => b && b.id);
}

export async function getBook(id) {
  const k = KEY + id;
  return (await browser.storage.local.get(k))[k] || null;
}

export async function saveBook(rec) {
  await browser.storage.local.set({ [KEY + rec.id]: rec });
  return rec;
}

export async function updateBook(id, patch) {
  const rec = await getBook(id);
  if (!rec) return null;
  Object.assign(rec, patch);
  return saveBook(rec);
}

export async function removeBook(id) {
  await browser.storage.local.remove(KEY + id);
  await deleteFile(id).catch(() => {});
}

// ---------------------------------------------------------------- settings

export const DEFAULTS = {
  theme: "light", // light | sepia | dark | auto
  font: "book", // book | serif | sans | mono-free
  size: 100, // percent
  lineHeight: 1.5, // 0 = the book's own
  margin: "medium", // small | medium | large
  layout: "pages", // pages | scroll
  spread: true, // two pages side by side on a wide window
  justify: "book", // book | left | justify
  bookStyles: true, // false: drop the publisher's style sheets
};

export const SIZES = [70, 80, 90, 100, 110, 120, 135, 150, 170, 200];
export const LINE_HEIGHTS = [0, 1.2, 1.35, 1.5, 1.7, 2];

export function cleanSettings(s) {
  const o = { ...DEFAULTS, ...(s && typeof s === "object" ? s : {}) };
  if (!["light", "sepia", "dark", "auto"].includes(o.theme)) o.theme = DEFAULTS.theme;
  if (!["book", "serif", "sans"].includes(o.font)) o.font = DEFAULTS.font;
  if (!SIZES.includes(Number(o.size))) o.size = DEFAULTS.size;
  o.size = Number(o.size);
  if (!LINE_HEIGHTS.includes(Number(o.lineHeight))) o.lineHeight = DEFAULTS.lineHeight;
  o.lineHeight = Number(o.lineHeight);
  if (!["small", "medium", "large"].includes(o.margin)) o.margin = DEFAULTS.margin;
  if (!["pages", "scroll"].includes(o.layout)) o.layout = DEFAULTS.layout;
  if (!["book", "left", "justify"].includes(o.justify)) o.justify = DEFAULTS.justify;
  o.spread = o.spread !== false;
  o.bookStyles = o.bookStyles !== false;
  return o;
}

export async function loadSettings() {
  return cleanSettings((await browser.storage.local.get("settings")).settings);
}

export async function saveSettings(s) {
  const clean = cleanSettings(s);
  await browser.storage.local.set({ settings: clean });
  return clean;
}
