// Reads an EPUB 2 or 3 file: container, package (OPF), reading order, table of
// contents (EPUB 3 nav or EPUB 2 NCX), cover, and the files inside, as blob
// URLs that only this page can load. Nothing here runs anything from the book.

import { openZip, ZipError } from "./zip.js";

export class BookError extends Error {
  constructor(code, detail = "") {
    super(code + (detail ? ": " + detail : ""));
    this.code = code; // notepub | drm | locked | damaged | empty | toolarge
  }
}

export const NS = {
  opf: "http://www.idpf.org/2007/opf",
  dc: "http://purl.org/dc/elements/1.1/",
  ops: "http://www.idpf.org/2007/ops",
  ncx: "http://www.daisy.org/z3986/2005/ncx/",
  xhtml: "http://www.w3.org/1999/xhtml",
  svg: "http://www.w3.org/2000/svg",
  xlink: "http://www.w3.org/1999/xlink",
  enc: "http://www.w3.org/2001/04/xmlenc#",
  container: "urn:oasis:names:tc:opendocument:xmlns:container",
};

const FONT_IDPF = "http://www.idpf.org/2008/embedding";
const FONT_ADOBE = "http://ns.adobe.com/pdf/enc#RC";

// Languages written from right to left: their books turn the other way unless they say otherwise.
const RTL_LANG = /^(ar|he|iw|fa|ur|yi|ps|sd|ug|dv|ckb)(-|_|$)/i;

const BASE = "https://book.quire.invalid/";
const BASE_ORIGIN = new URL(BASE).origin;

const TYPES = {
  xhtml: "application/xhtml+xml", xht: "application/xhtml+xml", html: "text/html", htm: "text/html",
  css: "text/css", svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
  gif: "image/gif", webp: "image/webp", avif: "image/avif", bmp: "image/bmp", ico: "image/x-icon",
  ttf: "font/ttf", otf: "font/otf", woff: "font/woff", woff2: "font/woff2",
  mp3: "audio/mpeg", m4a: "audio/mp4", ogg: "audio/ogg", oga: "audio/ogg", wav: "audio/wav", opus: "audio/ogg",
  mp4: "video/mp4", m4v: "video/mp4", webm: "video/webm", ogv: "video/ogg", vtt: "text/vtt",
  ncx: "application/x-dtbncx+xml", opf: "application/oebps-package+xml", xml: "application/xml", txt: "text/plain",
  js: "text/plain",
};

export function typeFromName(path) {
  const m = /\.([a-z0-9]+)$/i.exec(path || "");
  return (m && TYPES[m[1].toLowerCase()]) || "application/octet-stream";
}

function encodePath(path) {
  return path.split("/").map((s) => encodeURIComponent(s)).join("/");
}

function decode(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/**
 * Resolve `href` as written in `fromFile` (a path inside the zip). Returns
 * { path, hash } for a file of the book (path "" means the same file), or
 * { external: url } for anything outside it, or null when it can not be read.
 */
export function resolveHref(fromFile, href) {
  if (href == null) return null;
  const h = String(href).trim();
  if (!h) return null;
  let u;
  try {
    u = new URL(h, BASE + encodePath(fromFile || ""));
  } catch {
    return null;
  }
  if (u.origin !== BASE_ORIGIN || u.protocol !== "https:") {
    return { external: u.href, protocol: u.protocol };
  }
  return { path: decode(u.pathname.slice(1)), hash: u.hash ? decode(u.hash.slice(1)) : "" };
}

export function dirOf(path) {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i + 1);
}

/** Text of a file: BOM, then the XML declaration or a <meta charset>, then UTF-8. */
export function decodeText(bytes) {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder("utf-8").decode(bytes.subarray(3));
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  if (bytes.length >= 2 && bytes[0] === 0x3c && bytes[1] === 0) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes.length >= 2 && bytes[0] === 0 && bytes[1] === 0x3c) return new TextDecoder("utf-16be").decode(bytes);
  const head = new TextDecoder("windows-1252").decode(bytes.subarray(0, 1024));
  const m = /<\?xml[^>]*encoding\s*=\s*["']([A-Za-z0-9._-]+)["']/i.exec(head) || /<meta[^>]+charset\s*=\s*["']?([A-Za-z0-9._-]+)/i.exec(head);
  let decoder;
  try {
    decoder = new TextDecoder(m ? m[1] : "utf-8");
  } catch {
    decoder = new TextDecoder("utf-8");
  }
  // A label that could be read as plain letters was not written in UTF-16, whatever it says.
  if (decoder.encoding.startsWith("utf-16")) decoder = new TextDecoder("utf-8");
  return decoder.decode(bytes);
}

export function parseXml(text) {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.documentElement.localName === "parsererror" || doc.getElementsByTagNameNS("*", "parsererror").length) return null;
  return doc;
}

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const SELF_CLOSED = /<([A-Za-z][\w:.-]*)((?:"[^"]*"|'[^']*'|[^<>"'])*?)\/>/g;

/**
 * Parse XHTML that is not well-formed as HTML. HTML does not know <title/> or
 * <a id="x"/>: it would leave them open and swallow the text after them, so
 * they are closed first.
 */
export function parseBroken(raw) {
  const closed = raw.replace(SELF_CLOSED, (tag, name, attrs) => (VOID.has(name.toLowerCase()) ? tag : `<${name}${attrs}></${name}>`));
  return new DOMParser().parseFromString(closed, "text/html");
}

function all(root, localName, ns = "*") {
  return root ? [...root.getElementsByTagNameNS(ns, localName)] : [];
}

function first(root, localName, ns = "*") {
  return root ? root.getElementsByTagNameNS(ns, localName)[0] || null : null;
}

function text(el) {
  return el ? el.textContent.replace(/\s+/g, " ").trim() : "";
}

function epubType(el) {
  return (el.getAttributeNS(NS.ops, "type") || el.getAttribute("epub:type") || "").split(/\s+/);
}

// --------------------------------------------------------------- the book

export async function openBook(blob) {
  let zip;
  try {
    zip = await openZip(blob);
  } catch (e) {
    throw asBookError(e);
  }
  const book = new Book(zip);
  try {
    await book.load();
  } catch (e) {
    // These files say that a shop's protection was used. On their own they lock nothing.
    if (["META-INF/rights.xml", "META-INF/sinf.xml"].some((n) => zip.has(n))) throw new BookError("drm", String(e));
    throw asBookError(e);
  }
  return book;
}

const ZIP_CODES = { notzip: "notepub", encrypted: "locked", toolarge: "toolarge" };

function asBookError(e) {
  return e instanceof ZipError ? new BookError(ZIP_CODES[e.code] || "damaged", e.message) : e;
}

export class Book {
  constructor(zip) {
    this.zip = zip;
    this.urls = new Map(); // path -> blob URL
    this.pending = new Map();
    this.fontKeys = new Map(); // path -> { algorithm }
    this.meta = {};
    this.manifest = new Map();
    this.spine = [];
    this.toc = [];
    this.coverPath = "";
    this.navPath = "";
    this.closed = false;
  }

  async text(path) {
    return decodeText(await this.zip.bytes(path));
  }

  async xml(path) {
    return parseXml(await this.text(path));
  }

  async load() {
    const zip = this.zip;
    let opfPath = "";
    if (zip.has("META-INF/container.xml")) {
      const c = await this.xml("META-INF/container.xml").catch(() => null);
      const roots = all(c, "rootfile");
      const root = roots.find((r) => (r.getAttribute("media-type") || "") === "application/oebps-package+xml") || roots[0];
      if (root) opfPath = decode(root.getAttribute("full-path") || "");
    }
    if (!opfPath || !zip.has(opfPath)) opfPath = zip.names().find((n) => /\.opf$/i.test(n)) || "";
    if (!opfPath) throw new BookError("notepub", "no package file");
    opfPath = zip.find(opfPath).name;
    this.opfPath = opfPath;
    const opf = await this.xml(opfPath);
    if (!opf) throw new BookError("damaged", "package file is not XML");
    const pkg = opf.documentElement;
    this.version = pkg.getAttribute("version") || "";

    // Metadata
    const md = first(pkg, "metadata");
    const uidId = pkg.getAttribute("unique-identifier");
    const ids = all(md, "identifier", NS.dc);
    const uid = ids.find((i) => i.getAttribute("id") === uidId) || ids[0];
    const metas = all(md, "meta");
    const prop = (name) => {
      const m = metas.find((x) => x.getAttribute("property") === name);
      return m ? text(m) : "";
    };
    const titles = all(md, "title", NS.dc);
    let title = titles[0];
    for (const t of titles) {
      const id = t.getAttribute("id");
      if (id && metas.some((m) => m.getAttribute("refines") === "#" + id && m.getAttribute("property") === "title-type" && text(m) === "main")) title = t;
    }
    this.meta = {
      title: text(title),
      creators: all(md, "creator", NS.dc).map(text).filter(Boolean),
      language: text(first(md, "language", NS.dc)),
      identifier: uid ? uid.textContent.trim() : "",
      publisher: text(first(md, "publisher", NS.dc)),
      description: text(first(md, "description", NS.dc)).replace(/<[^>]*>/g, ""),
      fixed: prop("rendition:layout") === "pre-paginated",
    };

    // Manifest
    for (const it of all(first(pkg, "manifest"), "item")) {
      const id = it.getAttribute("id");
      const r = resolveHref(opfPath, it.getAttribute("href"));
      if (!id || !r || !r.path) continue;
      const entry = zip.find(r.path);
      const path = entry ? entry.name : r.path;
      this.manifest.set(id, {
        id, path,
        type: (it.getAttribute("media-type") || typeFromName(path)).toLowerCase(),
        props: new Set((it.getAttribute("properties") || "").split(/\s+/).filter(Boolean)),
        exists: !!entry,
        fallback: it.getAttribute("fallback") || "",
      });
    }

    // Reading order
    const spineEl = first(pkg, "spine");
    const turns = (spineEl && spineEl.getAttribute("page-progression-direction")) || "";
    this.rtl = turns === "rtl" || (turns !== "ltr" && RTL_LANG.test(this.meta.language));
    for (const ref of all(spineEl, "itemref")) {
      let item = this.manifest.get(ref.getAttribute("idref"));
      // A spine item in a type a browser can not show may name a fallback that it can.
      for (let hops = 0; item && !isDoc(item.type) && item.fallback && hops < 5; hops++) item = this.manifest.get(item.fallback);
      if (!item || !item.exists || !(isDoc(item.type) || item.type.startsWith("image/"))) continue;
      const props = (ref.getAttribute("properties") || "").split(/\s+/);
      this.spine.push({
        index: this.spine.length, path: item.path, type: item.type, id: item.id,
        linear: ref.getAttribute("linear") !== "no",
        size: Math.max(1, zip.size(item.path)),
        fixed: this.meta.fixed ? !props.includes("rendition:layout-reflowable") : props.includes("rendition:layout-pre-paginated"),
      });
    }
    if (!this.spine.length) throw new BookError("empty", "nothing to read in the reading order");
    let at = 0;
    for (const s of this.spine) {
      s.start = at;
      at += s.size;
    }
    this.totalSize = at;
    this.byPath = new Map(); // a file listed twice: its first place
    for (const s of this.spine) if (!this.byPath.has(s.path)) this.byPath.set(s.path, s.index);

    await this.loadEncryption();

    // Cover
    const items = [...this.manifest.values()];
    let cover = items.find((i) => i.props.has("cover-image"));
    if (!cover) {
      const m = metas.find((x) => x.getAttribute("name") === "cover");
      const c = m && this.manifest.get(m.getAttribute("content"));
      if (c && c.type.startsWith("image/")) cover = c;
    }
    if (!cover) {
      const ref = all(first(pkg, "guide"), "reference").find((r) => (r.getAttribute("type") || "").toLowerCase() === "cover");
      const r = ref && resolveHref(opfPath, ref.getAttribute("href"));
      if (r && r.path && typeFromName(r.path).startsWith("image/")) cover = { path: r.path, type: typeFromName(r.path), exists: zip.has(r.path) };
    }
    if (!cover) cover = items.find((i) => i.type.startsWith("image/") && /cover/i.test(i.id + " " + i.path));
    if (cover && cover.exists) this.coverPath = cover.path;
    this.coverPage = ""; // a cover given as a page: the first image in it, found on demand
    if (!this.coverPath) {
      const ref = all(first(pkg, "guide"), "reference").find((r) => /cover/i.test(r.getAttribute("type") || ""));
      const r = ref && resolveHref(opfPath, ref.getAttribute("href"));
      this.coverPage = r && r.path && zip.has(r.path) ? r.path : this.spine[0].path;
    }

    // Table of contents
    const nav = items.find((i) => i.props.has("nav") && i.exists);
    if (nav) {
      this.navPath = nav.path;
      this.toc = await this.readNav(nav.path).catch(() => []);
    }
    if (!this.toc.length) {
      const tocId = spineEl && spineEl.getAttribute("toc");
      const ncx = (tocId && this.manifest.get(tocId)) || items.find((i) => i.type === "application/x-dtbncx+xml");
      if (ncx && ncx.exists) this.toc = await this.readNcx(ncx.path).catch(() => []);
    }
    if (!this.toc.length) {
      this.toc = this.spine.filter((s) => s.linear).map((s, n) => ({ label: "Section " + (n + 1), path: s.path, hash: "", spine: s.index, children: [] }));
    }
    this.flatToc = [];
    const walk = (list, depth) => {
      for (const e of list) {
        e.depth = depth;
        this.flatToc.push(e);
        walk(e.children, depth + 1);
      }
    };
    walk(this.toc, 0);
  }

  tocEntry(label, r) {
    const path = r && r.path ? (this.zip.find(r.path) || { name: r.path }).name : "";
    const spine = this.byPath.has(path) ? this.byPath.get(path) : -1;
    return { label: label || "Untitled", path, hash: r ? r.hash : "", spine, children: [] };
  }

  async readNav(path) {
    const raw = await this.text(path);
    const doc = parseXml(raw) || parseBroken(raw);
    const navs = all(doc, "nav");
    const nav = navs.find((n) => epubType(n).includes("toc")) || navs[0];
    if (!nav) return [];
    const self = this;
    function list(ol) {
      const out = [];
      for (const li of ol.children) {
        if (li.localName !== "li") continue;
        const sub = [...li.children].find((c) => c.localName === "ol" || c.localName === "ul");
        const own = [...li.children].filter((c) => c !== sub);
        const pick = (name) => own.find((c) => c.localName === name) || own.map((c) => first(c, name)).find(Boolean);
        const a = pick("a") || pick("span");
        const label = a ? text(a) || (a.getAttribute("title") || "") : "";
        const href = a && a.localName === "a" ? a.getAttribute("href") : null;
        const r = href ? resolveHref(path, href) : null;
        const entry = self.tocEntry(label, r && r.path != null ? r : null);
        if (sub) entry.children = list(sub);
        if (!entry.path && entry.children.length) {
          entry.path = entry.children[0].path;
          entry.hash = entry.children[0].hash;
          entry.spine = entry.children[0].spine;
        }
        if (label || entry.children.length) out.push(entry);
      }
      return out;
    }
    const ol = [...nav.children].find((c) => c.localName === "ol" || c.localName === "ul");
    return ol ? list(ol) : [];
  }

  async readNcx(path) {
    const doc = await this.xml(path);
    const map = first(doc, "navMap");
    if (!map) return [];
    const self = this;
    function points(parent) {
      const out = [];
      for (const np of parent.children) {
        if (np.localName !== "navPoint") continue;
        const label = text(first(first(np, "navLabel"), "text"));
        const content = [...np.children].find((c) => c.localName === "content");
        const r = content ? resolveHref(path, content.getAttribute("src")) : null;
        const entry = self.tocEntry(label, r && r.path != null ? r : null);
        entry.children = points(np);
        out.push(entry);
      }
      return out;
    }
    return points(map);
  }

  // ------------------------------------------------------------ protection

  async loadEncryption() {
    if (!this.zip.has("META-INF/encryption.xml")) return;
    const doc = await this.xml("META-INF/encryption.xml").catch(() => null);
    if (!doc) return;
    const locked = [];
    for (const ed of all(doc, "EncryptedData")) {
      const method = first(ed, "EncryptionMethod");
      const alg = method ? method.getAttribute("Algorithm") : "";
      const ref = first(ed, "CipherReference");
      const uri = ref ? decode(ref.getAttribute("URI") || "") : "";
      const entry = this.zip.find(uri);
      const path = entry ? entry.name : uri;
      if (alg === FONT_IDPF || alg === FONT_ADOBE) this.fontKeys.set(path, alg);
      else locked.push(path);
    }
    if (locked.length) throw new BookError("drm", locked.slice(0, 3).join(", "));
  }

  /** Undo the font obfuscation EPUB allows (IDPF and Adobe): a XOR over the first bytes, keyed by the book's identifier. */
  async deobfuscate(path, bytes) {
    const alg = this.fontKeys.get(path);
    if (!alg) return bytes;
    const out = new Uint8Array(bytes);
    let key;
    let count;
    if (alg === FONT_IDPF) {
      const id = (this.meta.identifier || "").replace(/[ \t\r\n]/g, "");
      key = new Uint8Array(await crypto.subtle.digest("SHA-1", new TextEncoder().encode(id)));
      count = 1040;
    } else {
      const hex = (this.meta.identifier || "").replace(/^urn:uuid:/i, "").replace(/[^0-9a-f]/gi, "");
      if (hex.length < 32) return bytes;
      key = new Uint8Array(16);
      for (let i = 0; i < 16; i++) key[i] = parseInt(hex.substr(i * 2, 2), 16);
      count = 1024;
    }
    for (let i = 0; i < Math.min(count, out.length); i++) out[i] ^= key[i % key.length];
    return out;
  }

  // ------------------------------------------------------------- resources

  typeOf(path) {
    for (const it of this.manifest.values()) if (it.path === path) return it.type;
    return typeFromName(path);
  }

  /** A blob URL for a file of the book (images, fonts, audio, style sheets after they were rewritten). */
  async url(path, type) {
    const entry = this.zip.find(path);
    if (!entry) return null;
    const key = entry.name;
    if (this.urls.has(key)) return this.urls.get(key);
    if (this.pending.has(key)) return this.pending.get(key);
    const job = (async () => {
      let bytes = await this.zip.bytes(key);
      bytes = await this.deobfuscate(key, bytes);
      if (this.closed) return null;
      const u = URL.createObjectURL(new Blob([bytes], { type: type || this.typeOf(key) }));
      this.urls.set(key, u);
      return u;
    })().catch(() => null).finally(() => this.pending.delete(key));
    this.pending.set(key, job);
    return job;
  }

  async coverBlob() {
    let path = this.coverPath;
    if (!path && this.coverPage) {
      try {
        const raw = await this.text(this.coverPage);
        const doc = parseXml(raw) || parseBroken(raw);
        const img = first(doc, "img") || first(doc, "image");
        const href = img && (img.getAttribute("src") || img.getAttribute("href") || img.getAttributeNS(NS.xlink, "href"));
        const r = href && resolveHref(this.coverPage, href);
        if (r && r.path && this.zip.has(r.path)) path = this.zip.find(r.path).name;
      } catch {
        path = "";
      }
    }
    if (!path) return null;
    try {
      return new Blob([await this.zip.bytes(path)], { type: this.typeOf(path) });
    } catch {
      return null;
    }
  }

  spineIndexOf(path) {
    const e = this.zip.find(path);
    const n = e ? e.name : path;
    return this.byPath.has(n) ? this.byPath.get(n) : -1;
  }

  close() {
    this.closed = true;
    for (const u of this.urls.values()) URL.revokeObjectURL(u);
    this.urls.clear();
  }
}

export function isDoc(type) {
  return type === "application/xhtml+xml" || type === "text/html" || type === "image/svg+xml";
}
