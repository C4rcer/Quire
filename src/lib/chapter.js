// One file of the reading order, made safe to show: parsed (XHTML, or HTML
// when the XHTML is broken), stripped of scripts, frames, plug-ins, event
// handlers, javascript: links, <base> and <meta refresh>, then its images,
// style sheets, fonts and media pointed at blob URLs of the book's own files.
// Anything on the internet is left pointing nowhere: the reader frame's CSP
// allows blob: and data: only, so a book can not load or send anything.

import { NS, parseXml, resolveHref } from "./epub.js";

const DROP = new Set([
  "script", "iframe", "frame", "frameset", "object", "embed", "applet", "base", "meta", "portal",
  "noscript", "template", "dialog", "fencedframe",
]);
const URL_ATTRS = ["href", "src", "action", "formaction", "poster", "data", "background", "cite", "longdesc", "srcset"];
const MEDIA = new Set(["img", "audio", "video", "source", "track", "input"]);

/** Parse a spine file into a Document, sanitized, with links marked. No resources yet. */
export function parseChapter(raw, path, type) {
  let doc = null;
  if (type !== "text/html") doc = parseXml(raw);
  if (!doc || !doc.documentElement || (doc.documentElement.namespaceURI !== NS.xhtml && doc.documentElement.namespaceURI !== NS.svg)) {
    doc = new DOMParser().parseFromString(raw, "text/html");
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
    if (name === "a" || (name === "area")) markLink(n, path);
    if (n.namespaceURI === NS.svg && name === "a") markLink(n, path);
    if (name === "form") n.removeAttribute("action");
  }
  for (const n of drop) n.remove();
}

function markLink(a, path) {
  const href = a.getAttribute("href") ?? a.getAttributeNS(NS.xlink, "href");
  if (href == null) return;
  const r = resolveHref(path, href);
  a.removeAttribute("data-quire-href");
  a.removeAttribute("data-quire-ext");
  if (!r) return;
  if (r.external) {
    if (/^(https?|mailto):$/.test(r.protocol)) a.setAttribute("data-quire-ext", r.external);
    return;
  }
  a.setAttribute("data-quire-href", (r.path || path) + (r.hash ? "#" + r.hash : ""));
}

// ---------------------------------------------------------------- resources

const URL_RE = /url\(\s*(["']?)([^"')]*?)\1\s*\)/gi;
const IMPORT_RE = /@import\s+(?:url\(\s*(["']?)([^"')]*?)\1\s*\)|(["'])([^"']*?)\3)[^;]*;/gi;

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
  css = await replaceAsync(css, IMPORT_RE, async (all, q1, u1, q2, u2) => {
    const r = resolveHref(fromPath, u1 || u2);
    if (!r || !r.path || depth > 4 || seen.has(r.path) || !book.zip.has(r.path)) return "";
    seen.add(r.path);
    const text = await book.text(r.path).catch(() => "");
    return rewriteCss(book, text, book.zip.find(r.path).name, depth + 1, seen);
  });
  return replaceAsync(css, URL_RE, async (all, q, u) => {
    const raw = (u || "").trim();
    if (!raw || raw.startsWith("#")) return all;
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
 * sheets (linked and inline, in order) as CSS text. The <link> and <style>
 * elements of the head are removed: the reader puts the CSS in its own frame.
 */
export async function prepareChapter(book, doc, path) {
  const css = [];
  const head = headOf(doc);
  const styleEls = [...doc.querySelectorAll("link, style")].filter((el) => !el.closest("svg"));
  for (const el of styleEls) {
    if (el.localName === "link") {
      const r = resolveHref(path, el.getAttribute("href"));
      if (r && r.path && book.zip.has(r.path)) {
        const p = book.zip.find(r.path).name;
        const text = await book.text(p).catch(() => "");
        css.push(await rewriteCss(book, text, p));
      }
    } else {
      css.push(await rewriteCss(book, el.textContent, path));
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

/** Lower case with accents taken off, one output character per input character (so indexes line up). */
export function fold(s) {
  let out = "";
  for (const ch of s) {
    let f = ch.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase();
    if (f.length !== ch.length) f = f.length > ch.length ? f.slice(0, ch.length) : f.padEnd(ch.length, " ");
    out += f;
  }
  return out;
}

/** Find `query` in the text nodes: [{ start: [node index, offset], end: [node index, offset], before, match, after }]. */
export function findIn(nodes, query, limit = 200) {
  const q = fold(query.replace(/\s+/g, " ").trim());
  if (!q) return [];
  let all = "";
  const starts = [];
  for (const n of nodes) {
    starts.push(all.length);
    all += n.data;
  }
  // Searching across line breaks in the markup: collapse whitespace in a copy, keeping a map back.
  let flat = "";
  const map = [];
  let space = false;
  const folded = fold(all);
  for (let i = 0; i < folded.length; i++) {
    const c = folded[i];
    if (/\s/.test(c)) {
      if (space) continue;
      space = true;
      flat += " ";
    } else {
      space = false;
      flat += c;
    }
    map.push(i);
  }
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
    const s = map[at];
    const e = map[at + q.length - 1] + 1;
    const end = locate(e - 1);
    end[1] += 1;
    out.push({
      start: locate(s), end,
      before: all.slice(Math.max(0, s - 60), s).replace(/\s+/g, " ").replace(/^\S*\s/, ""),
      match: all.slice(s, e).replace(/\s+/g, " "),
      after: all.slice(e, e + 80).replace(/\s+/g, " ").replace(/\s\S*$/, ""),
    });
  }
  return out;
}
