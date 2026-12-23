// One file of the reading order, made safe to show: parsed (XHTML, or HTML
// when the XHTML is broken), stripped of scripts, frames, plug-ins, event
// handlers, javascript: links, <base> and <meta refresh>, then its images,
// style sheets, fonts and media pointed at blob URLs of the book's own files.
// Anything on the internet is left pointing nowhere: the reader frame's CSP
// allows blob: and data: only, so a book can not load or send anything.

import { NS, parseXml, parseBroken, resolveHref, typeFromName } from "./epub.js";

const DROP = new Set([
  "script", "iframe", "frame", "frameset", "embed", "applet", "base", "meta", "portal",
  "template", "dialog", "fencedframe",
]);
const XHTML_NS = /xmlns\s*=\s*["']http:\/\/www\.w3\.org\/1999\/xhtml/i;
const URL_ATTRS = ["href", "src", "action", "formaction", "poster", "data", "background", "cite", "longdesc", "srcset"];
const MEDIA = new Set(["img", "audio", "video", "source", "track", "input"]);

/** Parse a spine file into a Document, sanitized, with links marked. No resources yet. */
export function parseChapter(raw, path, type) {
  let doc = null;
  if (type !== "text/html") doc = parseXml(raw);
  if (!doc || !doc.documentElement || (doc.documentElement.namespaceURI !== NS.xhtml && doc.documentElement.namespaceURI !== NS.svg)) {
    const xhtml = type !== "text/html" || XHTML_NS.test(raw.slice(0, 2000));
    doc = xhtml ? parseBroken(raw) : new DOMParser().parseFromString(raw, "text/html");
  }
  if (doc.documentElement.namespaceURI === NS.svg) {
    // A page that is one SVG image: put it in an HTML body.
    const html = new DOMParser().parseFromString("<!DOCTYPE html><html><head></head><body></body></html>", "text/html");
    html.body.append(html.importNode(doc.documentElement, true));
    doc = html;
  }
  const vp = [...doc.getElementsByTagNameNS("*", "meta")].find((m) => (m.getAttribute("name") || "").toLowerCase() === "viewport");
  const size = { width: 0, height: 0 };
  for (const part of (vp && vp.getAttribute("content") || "").split(/[,;]/)) {
    const m = /^\s*(width|height)\s*=\s*([\d.]+)/i.exec(part);
    if (m) size[m[1].toLowerCase()] = Number(m[2]);
  }
  sanitize(doc, path);
  doc.quireViewport = size.width > 0 && size.height > 0 ? size : null;
  return doc;
}

function bodyOf(doc) {
  return doc.body || doc.getElementsByTagNameNS(NS.xhtml, "body")[0] || null;
}

function headOf(doc) {
  return doc.head || doc.getElementsByTagNameNS(NS.xhtml, "head")[0] || null;
}

export function sanitize(doc, path) {
  const root = doc.documentElement;
  const drop = [];
  const objects = [];
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_PROCESSING_INSTRUCTION | NodeFilter.SHOW_COMMENT);
  for (let n = walker.currentNode; n; n = walker.nextNode()) {
    if (n.nodeType !== 1) {
      if (n !== root) drop.push(n);
      continue;
    }
    const name = n.localName.toLowerCase();
    if (DROP.has(name) || (name === "link" && !/\bstylesheet\b/i.test(n.getAttribute("rel") || ""))) {
      drop.push(n);
      continue;
    }
    if (name === "link" && /\balternate\b/i.test(n.getAttribute("rel") || "")) {
      drop.push(n);
      continue;
    }
    if (name === "object" || name === "noscript") objects.push(n);
    for (const a of [...n.attributes]) {
      const an = a.localName.toLowerCase();
      if (an.startsWith("on")) {
        n.removeAttributeNode(a);
        continue;
      }
      if (URL_ATTRS.includes(an) && /^\s*(javascript|vbscript|data:text\/html|livescript)/i.test(a.value)) {
        n.removeAttributeNode(a);
        continue;
      }
      if (an === "srcset" || an === "ping" || an === "autoplay" || an === "autofocus" || an === "target") {
        n.removeAttributeNode(a);
      }
    }
    if (name === "a" || name === "area") markLink(n, path);
    if (name === "form") n.removeAttribute("action");
  }
  for (const n of drop) n.remove();
  for (const n of objects) replaceObject(n);
}

/** An <object> that is a picture becomes an <img>; any other, and <noscript>, gives way to what is inside it. */
function replaceObject(n) {
  const data = n.localName.toLowerCase() === "object" ? n.getAttribute("data") : null;
  const type = (n.getAttribute("type") || typeFromName((data || "").replace(/[?#].*$/, ""))).toLowerCase();
  if (!data || !type.startsWith("image/")) {
    n.replaceWith(...n.childNodes);
    return;
  }
  const img = n.ownerDocument.createElementNS(NS.xhtml, "img");
  for (const a of ["id", "class", "style", "width", "height", "title"]) if (n.hasAttribute(a)) img.setAttribute(a, n.getAttribute(a));
  img.setAttribute("alt", n.textContent.replace(/\s+/g, " ").trim());
  img.setAttribute("src", data);
  n.replaceWith(img);
}

function markLink(a, path) {
  // Quire's own marks: a book must not be able to set them itself.
  a.removeAttribute("data-quire-href");
  a.removeAttribute("data-quire-ext");
  const href = a.getAttribute("href") ?? a.getAttributeNS(NS.xlink, "href");
  if (href == null) return;
  const r = resolveHref(path, href);
  if (!r) return;
  if (r.external) {
    if (/^(https?|mailto):$/.test(r.protocol)) a.setAttribute("data-quire-ext", r.external);
    return;
  }
  a.setAttribute("data-quire-href", (r.path || path) + (r.hash ? "#" + r.hash : ""));
}

// ---------------------------------------------------------------- resources

// An address in double quotes, in single quotes, or bare.
const URL_RE = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^"')\s][^)]*?))\s*\)/gi;
const IMPORT_RE = /@import\s+(?:url\(\s*(?:"([^"]*)"|'([^']*)'|([^"')\s][^)]*?))\s*\)|"([^"]*)"|'([^']*)')([^;]*);/gi;

async function replaceAsync(str, re, fn) {
  const jobs = [];
  str.replace(re, (...m) => {
    jobs.push(fn(...m));
    return m[0];
  });
  const out = await Promise.all(jobs);
  let i = 0;
  return str.replace(re, () => out[i++]);
}

/** CSS with @import inlined and every url() pointed at a blob URL of the book (or emptied, for anything else). */
export async function rewriteCss(book, css, fromPath, depth = 0, seen = new Set()) {
  css = await replaceAsync(css, IMPORT_RE, async (all, a, b, c, d, e, when) => {
    const r = resolveHref(fromPath, a || b || c || d || e);
    if (!r || !r.path || depth > 4 || seen.has(r.path) || !book.zip.has(r.path)) return "";
    seen.add(r.path);
    const text = await book.text(r.path).catch(() => "");
    const inner = await rewriteCss(book, text, book.zip.find(r.path).name, depth + 1, seen);
    const media = when.trim();
    return media && !/^(layer|supports)\b/i.test(media) ? `@media ${media} {\n${inner}\n}` : inner;
  });
  return replaceAsync(css, URL_RE, async (all, a, b, c) => {
    const raw = (a || b || c || "").trim();
    // blob: is what an imported sheet's own links were already turned into.
    if (!raw || raw.startsWith("#") || /^blob:/i.test(raw)) return all;
    if (/^data:/i.test(raw)) return /^data:(image|font|application\/(font|x-font)|audio|video)/i.test(raw) ? all : "url()";
    const r = resolveHref(fromPath, raw);
    if (!r || !r.path) return "url()";
    const url = await book.url(r.path);
    return url ? `url("${url}")` : "url()";
  });
}

async function setUrl(book, el, attr, path, ns = null) {
  const v = ns ? el.getAttributeNS(ns, attr) : el.getAttribute(attr);
  if (v == null) return;
  const raw = v.trim();
  if (/^data:image\//i.test(raw) || raw.startsWith("#")) return;
  const r = resolveHref(path, raw);
  const url = r && r.path ? await book.url(r.path) : null;
  if (url) {
    if (ns) el.setAttributeNS(ns, "xlink:" + attr, url);
    else el.setAttribute(attr, url);
  } else if (ns) {
    el.removeAttributeNS(ns, attr);
  } else {
    el.removeAttribute(attr);
  }
}

/**
 * Point every resource of a parsed chapter at blob URLs and collect its style
 * sheets (linked and inline, in order) as { text, media }. The <link> and <style>
 * elements of the head are removed: the reader puts the CSS in its own frame.
 */
export async function prepareChapter(book, doc, path) {
  const css = [];
  const head = headOf(doc);
  const styleEls = [...doc.querySelectorAll("link, style")].filter((el) => !el.closest("svg"));
  for (const el of styleEls) {
    const media = (el.getAttribute("media") || "").trim();
    if (el.localName === "link") {
      const r = resolveHref(path, el.getAttribute("href"));
      if (r && r.path && book.zip.has(r.path)) {
        const p = book.zip.find(r.path).name;
        const text = await book.text(p).catch(() => "");
        css.push({ text: await rewriteCss(book, text, p), media });
      }
    } else {
      css.push({ text: await rewriteCss(book, el.textContent, path), media });
    }
    el.remove();
  }
  const jobs = [];
  for (const el of doc.querySelectorAll("*")) {
    const name = el.localName.toLowerCase();
    if (MEDIA.has(name)) {
      if (name === "input" && (el.getAttribute("type") || "").toLowerCase() !== "image") continue;
      jobs.push(setUrl(book, el, "src", path));
      if (name === "video") jobs.push(setUrl(book, el, "poster", path));
    } else if (el.namespaceURI === NS.svg && (name === "image" || name === "feimage")) {
      if (el.hasAttribute("href")) jobs.push(setUrl(book, el, "href", path));
      if (el.hasAttributeNS(NS.xlink, "href")) jobs.push(setUrl(book, el, "href", path, NS.xlink));
    } else if (el.namespaceURI === NS.svg && name === "style") {
      jobs.push(rewriteCss(book, el.textContent, path).then((t) => { el.textContent = t; }));
    }
    if (el.hasAttribute("style") && /url\(|@import/i.test(el.getAttribute("style"))) {
      jobs.push(rewriteCss(book, el.getAttribute("style"), path).then((t) => el.setAttribute("style", t)));
    }
  }
  await Promise.all(jobs);
  if (head) {
    for (const el of [...head.children]) if (el.localName !== "title") el.remove();
  }
  return css;
}

// ------------------------------------------------------- text and positions

function skipText(node) {
  const p = node.parentNode;
  if (!p || p.nodeType !== 1) return false;
  const n = p.localName.toLowerCase();
  return n === "style" || n === "title" || n === "script";
}

/** Every text node of a body, in reading order (the same list for search, highlights and saved positions). */
export function textNodes(body) {
  const out = [];
  if (!body) return out;
  const doc = body.ownerDocument;
  const w = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) if (!skipText(n)) out.push(n);
  return out;
}

/** The path of a node from the body, as child indexes ("3/0/12"). */
export function nodePath(body, node) {
  const parts = [];
  for (let n = node; n && n !== body; n = n.parentNode) {
    const p = n.parentNode;
    if (!p) return null;
    parts.unshift(Array.prototype.indexOf.call(p.childNodes, n));
  }
  return parts.join("/");
}

export function nodeAt(body, path) {
  if (!body || typeof path !== "string" || !path) return null;
  let n = body;
  for (const s of path.split("/")) {
    const i = Number(s);
    if (!Number.isInteger(i) || !n.childNodes[i]) return null;
    n = n.childNodes[i];
  }
  return n;
}

export { bodyOf, headOf };

// ------------------------------------------------------------------ search

// Characters that books print and readers type differently, by code point.
const SAME = new Map([
  ...[0x2018, 0x2019, 0x201a, 0x201b, 0x2032, 0x02bc].map((c) => [c, "'"]),
  ...[0x201c, 0x201d, 0x201e, 0x201f, 0x2033].map((c) => [c, '"']),
  ...[0x2010, 0x2011, 0x2012, 0x2013, 0x2014, 0x2015, 0x2212].map((c) => [c, "-"]),
]);
// Soft hyphens and other marks with no shape of their own.
const UNSEEN = new Set([0xad, 0x200b, 0x200c, 0x200d, 0x2060, 0xfeff]);

/** Accents, Hebrew points and Arabic vowel marks; not the marks that make another letter in Japanese or Indian scripts. */
function isAccent(c) {
  return (c >= 0x300 && c <= 0x36f) || (c >= 0x591 && c <= 0x5c7) || (c >= 0x610 && c <= 0x61a) || (c >= 0x64b && c <= 0x65f) || c === 0x670;
}

/** One character as search sees it: lower case, no accents, plain quotes and hyphens. May be empty, or longer than it was. */
function foldChar(ch) {
  const c = ch.codePointAt(0);
  if (c < 0x80) return ch.toLowerCase();
  if (UNSEEN.has(c) || isAccent(c)) return "";
  if (SAME.has(c)) return SAME.get(c);
  const parts = ch.normalize(c >= 0xfb00 && c <= 0xfb06 ? "NFKD" : "NFD");
  let out = "";
  for (const p of parts) if (!isAccent(p.codePointAt(0))) out += p;
  return out.normalize("NFC").toLowerCase();
}

export function fold(s) {
  let out = "";
  for (const ch of s) out += foldChar(ch);
  return out;
}

/** Find `query` in the text nodes: [{ start: [node index, offset], end: [node index, offset], before, match, after }]. */
export function findIn(nodes, query, limit = 200) {
  const q = fold(query).replace(/\s+/g, " ").trim();
  if (!q) return [];
  let all = "";
  const starts = [];
  for (const n of nodes) {
    starts.push(all.length);
    all += n.data;
  }
  // The text as search sees it, whitespace collapsed (so a match can cross line
  // breaks in the markup), with the place in `all` where each character begins and ends.
  const chars = [];
  const from = [];
  const to = [];
  let space = false;
  let i = 0;
  for (const ch of all) {
    const end = i + ch.length;
    if (/\s/.test(ch) && ch.codePointAt(0) !== 0xfeff) {
      if (!space) {
        chars.push(" ");
        from.push(i);
        to.push(end);
      }
      space = true;
    } else {
      const f = foldChar(ch);
      if (f) space = false;
      for (let k = 0; k < f.length; k++) {
        chars.push(f[k]);
        from.push(i);
        to.push(end);
      }
    }
    i = end;
  }
  const flat = chars.join("");
  const locate = (pos) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= pos) lo = mid;
      else hi = mid - 1;
    }
    return [lo, pos - starts[lo]];
  };
  const out = [];
  for (let at = flat.indexOf(q); at >= 0 && out.length < limit; at = flat.indexOf(q, at + q.length)) {
    const s = from[at];
    const e = to[at + q.length - 1];
    const end = locate(e - 1);
    end[1] += 1;
    // Up to 60 characters before and 80 after, cut at a word unless the chapter begins or ends there.
    let before = all.slice(Math.max(0, s - 60), s).replace(/\s+/g, " ");
    before = s > 60 ? before.replace(/^\S*\s/, "") : before.trimStart();
    let after = all.slice(e, e + 80).replace(/\s+/g, " ");
    if (e + 80 < all.length) after = after.replace(/\s\S*$/, "");
    out.push({ start: locate(s), end, before, match: all.slice(s, e).replace(/\s+/g, " "), after });
  }
  return out;
}
