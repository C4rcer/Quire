// The page a book is read in: one sandboxed <iframe> (no scripts, the
// extension page's CSP plus its own "blob: and data: only" policy), filled
// with one file of the reading order at a time. Pages are CSS columns as
// wide as the frame; the frame's document is scrolled sideways one page at a
// time. In the scroll layout the chapter scrolls down instead.

import { parseChapter, prepareChapter, bodyOf, textNodes, nodePath, nodeAt } from "./chapter.js";
import { Fit } from "./fit.js";
import { NS } from "./epub.js";

const SVG_TYPE = "image/svg+xml";

const THEMES = {
  light: { bg: "#ffffff", fg: "#1d1d1f", link: "#0b57d0", dark: false },
  sepia: { bg: "#f6efdf", fg: "#4a3b28", link: "#8a4b12", dark: false },
  dark: { bg: "#18181b", fg: "#d9d9de", link: "#8ab4f8", dark: true },
};
const FONTS = {
  serif: 'Georgia, Cambria, "Iowan Old Style", "Palatino Linotype", "Noto Serif", "Times New Roman", serif',
  sans: 'system-ui, "Segoe UI", Roboto, "Noto Sans", "Helvetica Neue", Arial, sans-serif',
};
const MARGINS = { small: 0.035, medium: 0.07, large: 0.12 };

export function themeColors(name) {
  return THEMES[name] || THEMES.light;
}

/** An empty page holding one element, for a picture or a notice. */
function page(cls, tag) {
  const doc = new DOMParser().parseFromString("<!DOCTYPE html><html><head></head><body></body></html>", "text/html");
  doc.body.className = cls;
  doc.body.append(doc.createElement(tag));
  return doc;
}

function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export class Reader {
  constructor(frame, hooks = {}) {
    this.frame = frame;
    this.hooks = hooks; // onChange(loc), onLink(target), onTap(zone), onKey(event), onWheel
    this.book = null;
    this.settings = null;
    this.spine = -1;
    this.page = 0;
    this.pages = 1;
    this.body = null;
    this.fit = null; // what was changed so that the chapter's boxes fit the page
    this.noPages = false; // the chapter has something that no page can hold: it scrolls instead
    this.sideways = false; // the scrolling chapter has something wider than the frame
    this.nodesCache = null;
    this.token = 0;
    this.history = [];
    this.busy = null; // a promise while a chapter is being put in place
    this.rtlText = null; // does the chapter's text run right to left? null: not looked at yet
    this.wheelTurn = 0; // when the wheel last turned a page
    this.wheelLast = 0; // when it last moved
    this.wheelSum = 0;
    this.clickTurn = null; // what the last click did, if it turned a page
    this.ready = this.whenFrameReady();
    this.resizeObs = new ResizeObserver(() => this.onResize());
    this.resizeObs.observe(frame);
  }

  whenFrameReady() {
    return new Promise((resolve) => {
      const ok = () => {
        const d = this.frame.contentDocument;
        return d && d.readyState === "complete" && d.body && d.getElementById("quire-user");
      };
      if (ok()) {
        resolve();
        return;
      }
      const tick = () => (ok() ? resolve() : setTimeout(tick, 30));
      this.frame.addEventListener("load", tick, { once: true });
      setTimeout(tick, 50);
    });
  }

  get doc() {
    return this.frame.contentDocument;
  }

  get win() {
    return this.frame.contentWindow;
  }

  /** One picture or one fixed page, shown whole: nothing in it to scroll or to break into pages. */
  get single() {
    return !!this.item && (this.item.fixed || this.item.type.startsWith("image/"));
  }

  /** Is the chapter shown as one long column to scroll through? */
  get scrolls() {
    return (this.settings.layout === "scroll" || this.noPages) && !this.single;
  }

  /** Do swipes and clicks at the edges turn pages? Not where the user chose to scroll, or has to scroll sideways. */
  get turns() {
    return !this.scrolls || (this.noPages && !this.sideways);
  }

  /** Does the next page lie to the left? */
  get rtl() {
    return !!(this.book && this.book.rtl) || this.rtlText === true;
  }

  async open(book, settings, pos) {
    await this.ready;
    this.clickTurn = () => {}; // so that the second half of a double click on the cover does nothing here
    this.book = book;
    this.settings = settings;
    this.history = [];
    this.bindFrame();
    const p = pos && Number.isInteger(pos.spine) && book.spine[pos.spine] ? pos : null;
    if (p) await this.display(p.spine, { anchor: p });
    else await this.display(0, { page: 0 });
  }

  close() {
    this.token++;
    this.book = null;
    this.body = null;
    this.fit = null;
    this.nodesCache = null;
    this.spine = -1;
    this.item = null;
    clearTimeout(this.scrollTimer);
    clearTimeout(this.resizeTimer);
    const d = this.doc;
    if (d && d.body) {
      d.querySelectorAll("style[data-book]").forEach((s) => s.remove());
      d.body.replaceChildren();
      d.documentElement.scrollLeft = 0;
      d.documentElement.scrollTop = 0;
    }
  }

  // ----------------------------------------------------------- frame events

  bindFrame() {
    const d = this.doc;
    if (!d || d.quireBound) return;
    d.quireBound = true;
    d.addEventListener("click", (e) => this.onClick(e), true);
    // Without this, Firefox selects a word at the second of two quick clicks.
    d.addEventListener("mousedown", (e) => { if (e.detail > 1 && this.clickTurn) e.preventDefault(); }, true);
    d.addEventListener("auxclick", (e) => this.onClick(e), true);
    d.addEventListener("keydown", (e) => this.hooks.onKey && this.hooks.onKey(e));
    d.addEventListener("wheel", (e) => this.onWheel(e), { passive: false });
    d.addEventListener("submit", (e) => e.preventDefault(), true);
    d.addEventListener("scroll", () => this.onScroll(), { passive: true });
    d.addEventListener("dragover", (e) => this.hooks.onDrag && this.hooks.onDrag(e));
    d.addEventListener("drop", (e) => this.hooks.onDrop && this.hooks.onDrop(e));
    // What makes a chapter longer after it was laid out: a late picture or video, a <details> that opens.
    // Not a style sheet: Quire's own one "loads" with every layout.
    const grown = (e) => { if (!this.busy && this.body && this.body.contains(e.target) && e.target.localName !== "style") this.onResize(); };
    for (const type of ["load", "loadedmetadata", "toggle"]) d.addEventListener(type, grown, true);
    let touch = null;
    d.addEventListener("touchstart", (e) => {
      const t = e.changedTouches[0];
      // Two fingers are a pinch, not a swipe.
      touch = t && e.touches.length === 1 ? { x: t.clientX, y: t.clientY } : null;
    }, { passive: true });
    d.addEventListener("touchend", (e) => {
      const t = e.changedTouches[0];
      if (!touch || !t) return;
      const dx = t.clientX - touch.x;
      const dy = t.clientY - touch.y;
      touch = null;
      if (!this.book || !this.item || !this.turns || this.selecting()) return;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) {
        this.swiped = Date.now();
        if ((dx < 0) !== this.rtl) this.next();
        else this.prev();
      }
    }, { passive: true });
  }

  selecting() {
    const sel = this.win.getSelection();
    return !!sel && !sel.isCollapsed;
  }

  onClick(e) {
    // Quick clicks at the page's edge turn a page each, also when the new page has a link under the pointer.
    if (e.type === "click" && e.button === 0 && e.detail > 1 && this.clickTurn) {
      e.preventDefault();
      this.clickTurn();
      return;
    }
    this.clickTurn = null;
    const a = e.target.closest ? e.target.closest("a, area") : null;
    if (a) {
      e.preventDefault();
      if (e.type === "auxclick" && e.button !== 1) return;
      const ext = a.getAttribute("data-quire-ext");
      const inside = a.getAttribute("data-quire-href");
      if (ext) this.hooks.onLink && this.hooks.onLink({ external: ext });
      else if (inside) this.follow(inside);
      return;
    }
    if (e.type !== "click" || e.button !== 0) return;
    if (this.swiped && Date.now() - this.swiped < 400) return;
    if (!this.book || !this.item || this.selecting()) return;
    if (e.target.closest && e.target.closest("audio, video, input, select, textarea, button, label, summary, details")) return;
    const w = this.doc.documentElement.clientWidth;
    const x = e.clientX;
    let zone = "middle";
    if (x < w * 0.25) zone = "left";
    else if (x > w * 0.75) zone = "right";
    if (this.turns && zone !== "middle") {
      this.clickTurn = (zone === "right") !== this.rtl ? () => this.next() : () => this.prev();
      this.clickTurn();
    }
    if (this.hooks.onTap) this.hooks.onTap(zone);
  }

  onWheel(e) {
    if (!this.book || !this.item || e.ctrlKey) return;
    const down = Math.abs(e.deltaY) > Math.abs(e.deltaX);
    const d = down ? e.deltaY : e.deltaX;
    // Firefox scrolls through what scrolls. At the end of a chapter that had to, the wheel goes on turning pages.
    if (this.scrolls && !(this.noPages && down && this.atEdge(d))) return;
    e.preventDefault();
    const now = Date.now();
    // A touchpad sends many small steps: they add up until the fingers rest.
    if (now - this.wheelLast > 600) this.wheelSum = 0;
    this.wheelLast = now;
    if (now - this.wheelTurn < 350) return;
    this.wheelSum += d * (e.deltaMode === 1 ? 30 : e.deltaMode === 2 ? 600 : 1);
    if (Math.abs(this.wheelSum) < 40) return;
    this.wheelTurn = now;
    const dir = this.wheelSum;
    this.wheelSum = 0;
    if (dir > 0) this.next();
    else this.prev();
  }

  /**
   * Scrolling Quire did not ask for: the user scrolling in the scroll layout,
   * or, in the page layout, Firefox's own find bar or a text selection dragged
   * past the edge moving the page sideways. Pages snap back into place.
   */
  onScroll() {
    if (!this.book || this.spine < 0 || !this.geom || this.busy) return;
    const se = this.doc.scrollingElement || this.doc.documentElement;
    if (this.scrolls) {
      if (Math.abs(se.scrollTop - (this.expectTop ?? -1)) < 2) return;
      this.expectTop = null;
      this.sticky = null;
      this.page = Math.min(this.pages - 1, Math.floor(se.scrollTop / this.geom.h + 0.001));
      clearTimeout(this.scrollTimer);
      this.scrollTimer = setTimeout(() => this.emit("move"), 150);
      return;
    }
    const want = this.page * this.geom.w;
    if (Math.abs(this.scrollX() - want) < 2 && se.scrollTop === 0) return;
    clearTimeout(this.scrollTimer);
    this.scrollTimer = setTimeout(() => {
      if (!this.book || this.busy) return;
      const now = this.scrollX();
      if (Math.abs(now - this.page * this.geom.w) < 2 && se.scrollTop === 0) return;
      this.sticky = null;
      this.goPage(Math.floor((now + this.geom.w / 2) / this.geom.w));
      this.emit("move");
    }, 120);
  }

  onResize() {
    if (!this.book || this.spine < 0) return;
    clearTimeout(this.resizeTimer);
    this.resizeTimer = setTimeout(() => this.relayout(), 120);
  }

  // ------------------------------------------------------------ rendering

  /**
   * Show spine item `index`, then go to `target`: { page } | { last } | { hash } |
   * { anchor } | { frac } | { seen } | { hit }. While it loads, `busy` holds page
   * turns and changes of layout back: page and pages still describe the old chapter.
   */
  async display(index, target = { page: 0 }, kind = "move") {
    const job = this.show(index, target, kind);
    const done = () => {
      if (this.busy === busy) this.busy = null;
    };
    const busy = job.then(done, done);
    this.busy = busy;
    return job;
  }

  async settled() {
    while (this.busy) await this.busy;
  }

  async show(index, target, kind) {
    const book = this.book;
    if (!book || !book.spine[index]) return false;
    const token = ++this.token;
    this.sticky = null;
    if (index !== this.spine) {
      const s = book.spine[index];
      let doc;
      let css;
      try {
        if (s.type.startsWith("image/") && s.type !== SVG_TYPE) {
          doc = page("quire-image-page", "img");
          doc.body.firstChild.setAttribute("alt", "");
          doc.body.firstChild.setAttribute("src", encodeURIComponent(s.path.split("/").pop()));
        } else {
          doc = parseChapter(await book.text(s.path), s.path, s.type);
        }
        css = await prepareChapter(book, doc, s.path);
      } catch {
        // One damaged file must not stop the rest of the book.
        doc = page("quire-damaged", "p");
        doc.body.firstChild.textContent = "This part of the book is damaged and can't be shown. You can go on to the next part.";
        css = [];
      }
      if (token !== this.token) return false;
      this.mount(doc, css, s);
      this.spine = index;
      await this.settle(token);
      if (token !== this.token) return false;
    }
    this.layout();
    this.goTarget(target);
    this.emit(kind);
    return true;
  }

  mount(srcDoc, css, item) {
    const d = this.doc;
    const html = d.documentElement;
    for (const a of [...html.attributes]) html.removeAttribute(a.name);
    const srcHtml = srcDoc.documentElement;
    const lang = srcHtml.getAttribute("lang") || srcHtml.getAttributeNS("http://www.w3.org/XML/1998/namespace", "lang") || this.book.meta.language || "";
    if (lang) html.setAttribute("lang", lang);
    for (const n of ["dir", "class"]) if (srcHtml.getAttribute(n)) html.setAttribute(n, srcHtml.getAttribute(n));
    this.item = item;
    this.bookCss = css;
    this.putBookCss();
    const src = bodyOf(srcDoc);
    let body;
    if (src) {
      body = d.importNode(src, true);
      if (body.localName !== "body" || body.namespaceURI !== NS.xhtml) {
        const b = d.createElement("body");
        b.append(...body.childNodes);
        body = b;
      }
    } else {
      body = d.createElement("body");
    }
    for (const a of [...body.attributes]) if (a.namespaceURI && a.namespaceURI !== NS.xhtml) body.removeAttributeNode(a);
    html.replaceChild(body, d.body);
    this.body = body;
    this.fit = new Fit(body);
    this.nodesCache = null;
    this.rtlText = null;
    this.viewport = srcDoc.quireViewport || null;
    if (item.fixed) this.readViewport(srcDoc);
    const svg = item.type === SVG_TYPE ? body.querySelector("svg") : null;
    if (svg && !svg.hasAttribute("viewBox")) {
      // Without a viewBox a picture can't be fitted to the page.
      const [w, h] = ["width", "height"].map((a) => parseFloat(svg.getAttribute(a)));
      if (w > 0 && h > 0) svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
    }
    this.clearHighlight();
  }

  /** The book's own style sheets, before Quire's; none when the reader turned them off (a fixed page needs them). */
  putBookCss() {
    const d = this.doc;
    d.querySelectorAll("style[data-book]").forEach((s) => s.remove());
    if (!this.settings.bookStyles && !this.item.fixed) return;
    const user = d.getElementById("quire-user");
    for (const { text, media } of this.bookCss || []) {
      const st = d.createElement("style");
      st.setAttribute("data-book", "");
      if (media) st.media = media;
      st.textContent = text;
      d.head.insertBefore(st, user);
    }
  }

  readViewport() {
    // The size a fixed-layout page was made for, from its own <meta name="viewport"> (kept aside by parseChapter).
    const v = this.viewport;
    if (v && v.width > 0 && v.height > 0) return;
    const img = this.body.querySelector("img, svg");
    let w = 0;
    let h = 0;
    if (img && img.localName === "svg") {
      const vb = (img.getAttribute("viewBox") || "").split(/[\s,]+/).map(Number);
      if (vb.length === 4) [w, h] = [vb[2], vb[3]];
    }
    this.viewport = w > 0 && h > 0 ? { width: w, height: h } : null;
  }

  async settle(token) {
    // Pictures and fonts change how many pages a chapter has: wait for them (briefly).
    const imgs = [...this.body.querySelectorAll("img")];
    const jobs = imgs.map((i) => (i.complete ? null : i.decode().catch(() => {}))).filter(Boolean);
    try {
      jobs.push(this.doc.fonts.ready);
    } catch {
      /* no fonts API */
    }
    await Promise.race([Promise.all(jobs), wait(2500)]);
    if (token === this.token) await new Promise((r) => requestAnimationFrame(() => r()));
  }

  // --------------------------------------------------------------- layout

  frameSize() {
    const d = this.doc;
    // Only the scroll layout has a scrollbar to leave room for; it may still be there while the page layout is worked out.
    const w = (this.scrolls && d.documentElement.clientWidth) || this.frame.clientWidth;
    return { w: Math.max(1, w), h: Math.max(1, this.frame.clientHeight) };
  }

  userCss() {
    const s = this.settings;
    const t = themeColors(s.theme);
    const { w, h } = this.frameSize();
    this.geom = { w, h, px: 0, py: 0, cols: 1, colW: w, colH: h };
    const fs = 16 * (s.size / 100);
    const out = [];
    out.push(`:root { color-scheme: ${t.dark ? "dark" : "light"}; }`);
    out.push(`::highlight(quire-search) { background-color: #ffd54a; color: #111; }`);
    out.push(`::highlight(quire-hit) { background-color: #ff9f1a; color: #111; }`);
    out.push(`html { background: ${t.bg} !important; color: ${t.fg} !important; }`);

    if (this.item && this.item.type === SVG_TYPE) {
      out.push(`html, body { margin: 0 !important; height: 100% !important; overflow: hidden !important; }`);
      out.push(`body > svg { display: block; width: 100vw !important; height: 100vh !important; }`);
      return out.join("\n");
    }

    if (this.item && this.item.fixed) {
      // A fixed-layout page is a picture of a page: its own colors stay.
      const v = this.viewport;
      if (v) {
        const scale = Math.min(w / v.width, h / v.height);
        const ox = Math.max(0, (w - v.width * scale) / 2);
        const oy = Math.max(0, (h - v.height * scale) / 2);
        out.push(`html { overflow: hidden !important; }`);
        out.push(`body { margin: 0 !important; width: ${v.width}px !important; height: ${v.height}px !important; overflow: hidden !important;` +
          ` transform-origin: 0 0 !important; transform: translate(${ox}px, ${oy}px) scale(${scale}) !important; }`);
      } else {
        out.push(`html, body { margin: 0 !important; height: 100% !important; overflow: hidden !important; }`);
        out.push(`body { display: flex !important; align-items: center; justify-content: center; }`);
        out.push(`img, svg { max-width: 100vw !important; max-height: 100vh !important; object-fit: contain; }`);
      }
      return out.join("\n");
    }

    if (this.item && this.item.type.startsWith("image/")) {
      out.push(`html, body { margin: 0 !important; height: 100% !important; overflow: hidden !important; }`);
      out.push(`body { display: flex !important; align-items: center; justify-content: center; }`);
      out.push(`img { max-width: 100vw; max-height: 100vh; object-fit: contain; }`);
      return out.join("\n");
    }

    out.push(`body { background: transparent !important; color: inherit; }`);
    out.push(`html { font-size: ${s.size}% !important; }`);
    if (s.font !== "book") {
      out.push(`body, body *:not(code):not(pre):not(kbd):not(samp):not(tt):not(code *):not(pre *):not(svg):not(svg *):not(math):not(math *) { font-family: ${FONTS[s.font]} !important; }`);
    }
    if (s.lineHeight > 0) {
      out.push(`body { line-height: ${s.lineHeight} !important; }`);
      out.push(`body *:not(svg):not(svg *):not(ruby):not(rt) { line-height: inherit !important; }`);
    }
    if (s.justify === "justify") out.push(`body p, body li, body blockquote, body dd { text-align: justify !important; hyphens: auto !important; }`);
    else if (s.justify === "left") out.push(`body p, body li, body blockquote, body dd { text-align: start !important; hyphens: manual !important; }`);
    if (s.theme !== "light") {
      out.push(`body *:not(img):not(svg):not(svg *):not(video):not(math *) { color: inherit !important; background-color: transparent !important; border-color: currentColor; }`);
      out.push(`a:link, a:visited, a:link *, a:visited * { color: ${t.link} !important; }`);
    }
    if (!s.bookStyles) {
      out.push(`body { font-family: ${FONTS.serif}; }`);
      out.push(`img { display: block; margin: 1em auto; }`);
    }
    out.push(`pre { white-space: pre-wrap !important; overflow-wrap: anywhere; }`);
    out.push(`img, svg, video, canvas, table { max-width: 100% !important; }`);
    out.push(`body * { column-span: none !important; content-visibility: visible !important; }`); // all of it has to be measured
    out.push(`body { overflow-wrap: break-word; -webkit-text-size-adjust: none; text-size-adjust: none; }`);
    out.push(`a[data-quire-href], a[data-quire-ext] { cursor: pointer; }`);

    const minPad = Math.round(Math.max(14, w * (MARGINS[s.margin] || MARGINS.medium)));
    const py = Math.round(Math.max(18, Math.min(64, h * 0.055)));
    const maxCol = Math.round(fs * 38);
    if (this.scrolls) {
      const px = Math.max(minPad, Math.round((w - maxCol) / 2));
      this.geom = { w, h, px, py, cols: 1, colW: w - 2 * px, colH: Infinity };
      out.push(`html { height: auto !important; overflow-x: ${this.sideways ? "auto" : "hidden"} !important; overflow-y: auto !important; margin: 0 !important;` +
        ` padding: 0 !important; columns: auto !important; writing-mode: horizontal-tb !important; }`);
      out.push(`body { box-sizing: border-box !important; width: auto !important; max-width: none !important; height: auto !important; min-height: 100vh; max-height: none !important;` +
        ` margin: 0 !important; padding: ${py}px ${px}px ${py * 2}px !important; columns: auto !important; writing-mode: horizontal-tb !important; overflow: visible !important;` +
        ` position: relative !important; inset: auto !important; transform: none !important; float: none !important; }`);
      return out.join("\n");
    }
    const cols = s.spread && w >= 900 && w > h * 1.15 ? 2 : 1;
    let px = minPad;
    if (cols === 1) px = Math.max(minPad, Math.round((w - maxCol) / 2));
    else px = Math.max(minPad, Math.round((w - 2 * maxCol) / 4));
    const gap = 2 * px;
    const colW = Math.floor((w - 2 * px - (cols - 1) * gap) / cols) - 1;
    const colH = h - 2 * py;
    this.geom = { w, h, px, py, cols, colW, colH };
    // Columns run the way the text does, and so does the scrolling that shows them.
    out.push(`html, body { direction: ${this.rtlText ? "rtl" : "ltr"} !important; }`);
    out.push(`html { width: 100% !important; height: 100% !important; max-width: none !important; overflow: hidden !important; margin: 0 !important; padding: 0 !important;` +
      ` columns: auto !important; writing-mode: horizontal-tb !important; transform: none !important; }`);
    out.push(`body { box-sizing: border-box !important; width: ${w}px !important; min-width: 0 !important; max-width: none !important; height: ${h}px !important;` +
      ` min-height: 0 !important; max-height: none !important; margin: 0 !important; padding: ${py}px ${px}px !important; column-width: ${colW}px !important;` +
      ` column-count: auto !important; column-gap: ${gap}px !important; column-fill: auto !important; column-rule: none !important; overflow: visible !important;` +
      ` position: static !important; transform: none !important; float: none !important; writing-mode: horizontal-tb !important; }`);
    out.push(`img, svg, video, canvas { max-height: ${colH}px !important; object-fit: contain; break-inside: avoid; }`);
    out.push(`figure, table, tr { break-inside: avoid; }`);
    return out.join("\n");
  }

  layout() {
    const d = this.doc;
    if (!d || !this.body) return;
    const user = d.getElementById("quire-user");
    this.fit.undo();
    this.noPages = false;
    this.sideways = false;
    if (this.rtlText === null) {
      user.textContent = "";
      this.rtlText = this.win.getComputedStyle(this.body).direction === "rtl";
    }
    user.textContent = this.userCss();
    d.documentElement.style.removeProperty("visibility");
    if (!this.single) this.fitBoxes(user);
    this.countPages();
  }

  /** Nothing of a chapter may stay out of sight: make its boxes fit, and scroll through what still doesn't. */
  fitBoxes(user) {
    const { w, h, px, colW, colH } = this.geom;
    const se = this.doc.scrollingElement || this.doc.documentElement;
    se.scrollTop = 0; // everything is measured from the start; whoever asked for the layout goes to the place next
    se.scrollLeft = 0;
    this.fit.run({ w: colW, h: colH, side: px, bottom: h });
    if (this.scrolls) {
      if (se.scrollWidth > se.clientWidth && this.fit.cutOff(this.textNodes(), { right: w })) {
        this.sideways = true;
        user.textContent = this.userCss();
      }
      // When the window changes, the text stays as it is until Quire has looked up the place in it.
      this.fit.set(this.body, { width: se.clientWidth + "px" });
    } else if (this.fit.tooWide || (se.scrollHeight > h + 1 && this.fit.cutOff(this.textNodes(), { bottom: h }))) {
      this.fit.undo();
      this.noPages = true;
      user.textContent = this.userCss();
      this.fitBoxes(user);
    }
  }

  countPages() {
    const d = this.doc;
    const se = d.scrollingElement || d.documentElement;
    // A hidden 1px marker outside the body stretches the scroll width to whole
    // pages: the columns' own overflow leaves out the padding after the last
    // column, so without it the last page could not scroll fully into place.
    let end = d.getElementById("quire-end");
    if (!end) {
      end = d.createElement("div");
      end.id = "quire-end";
      end.setAttribute("aria-hidden", "true");
      d.documentElement.appendChild(end);
    }
    end.style.cssText = "position:absolute;top:0;left:0;width:1px;height:1px;margin:0;padding:0;border:0;visibility:hidden;pointer-events:none;display:none";
    if (this.single) {
      this.pages = 1;
      return;
    }
    if (this.scrolls) {
      const vh = this.geom.h;
      this.pages = Math.max(1, Math.ceil((se.scrollHeight - 2) / vh));
      return;
    }
    const w = this.geom.w;
    // The last column's own width, not the padding after it, decides the count.
    this.pages = Math.max(1, Math.ceil((se.scrollWidth - this.geom.px - 1) / w));
    end.style.display = "block";
    end.style.left = (this.rtlText ? (1 - this.pages) * w : this.pages * w - 1) + "px";
  }

  /** How far the pages are scrolled, counted from the first page (Firefox counts down from 0 in right-to-left text). */
  scrollX() {
    const d = this.doc;
    return Math.abs((d.scrollingElement || d.documentElement).scrollLeft);
  }

  /**
   * The place to keep through a change of layout. Pages break in new places
   * after a change, so the first word of the new page is usually earlier than
   * the old one; the place from before the first change is kept until the
   * reader moves, so several changes in a row do not creep backwards.
   */
  keepPlace() {
    if (!this.sticky) this.sticky = this.anchor();
    return this.sticky;
  }

  async relayout() {
    // A chapter on its way in is laid out for the new size when it is ready.
    if (!this.book || this.spine < 0 || this.busy) return;
    const a = this.keepPlace();
    const was = a && this.rectAt(a);
    this.layout();
    if (a) this.goTarget({ anchor: a });
    else this.goPage(Math.min(this.page, this.pages - 1));
    if (was && this.scrolls) {
      // Where it was on the screen, so that nothing jumps.
      const r = this.rectAt(a);
      this.goScroll(this.currentY() + r.top - Math.max(0, Math.min(was.top, this.geom.h / 2)));
    }
    this.emit();
  }

  async applySettings(settings) {
    const old = this.settings;
    // The place has to be looked up in the layout it is shown in. A chapter on its way in has its own to go to.
    if (this.book && this.spine >= 0 && !this.busy) this.keepPlace();
    this.settings = settings;
    await this.settled();
    if (!this.book || this.spine < 0) return;
    if (old && old.bookStyles !== settings.bookStyles) {
      this.putBookCss();
      this.rtlText = null;
      await this.relayout();
      await this.settle(this.token);
    }
    await this.relayout();
  }

  // ------------------------------------------------------------- moving

  goPage(p) {
    const d = this.doc;
    const se = d.scrollingElement || d.documentElement;
    this.page = Math.max(0, Math.min(this.pages - 1, p));
    if (this.scrolls || this.single) {
      se.scrollLeft = 0;
      if (this.scrolls) se.scrollTop = Math.round(this.page * this.geom.h);
      else se.scrollTop = 0;
      this.expectTop = se.scrollTop;
      return;
    }
    se.scrollTop = 0;
    se.scrollLeft = this.page * this.geom.w * (this.rtlText ? -1 : 1);
  }

  /** The page (or, in the scroll layout, the scroll position) for a box of the chapter. */
  pageOfRect(r) {
    const d = this.doc;
    const se = d.scrollingElement || d.documentElement;
    if (this.single) return 0;
    if (this.scrolls) return Math.max(0, r.top + se.scrollTop - this.geom.py);
    return Math.floor((this.startOf(r) + 1) / this.geom.w);
  }

  /** How far into the row of pages a box begins, and ends, in reading direction. */
  startOf(r) {
    return (this.rtlText ? this.geom.w - r.right : r.left) + this.scrollX();
  }

  endOf(r) {
    return (this.rtlText ? this.geom.w - r.left : r.right) + this.scrollX();
  }

  goScroll(y) {
    const d = this.doc;
    const se = d.scrollingElement || d.documentElement;
    se.scrollTop = Math.max(0, Math.round(y));
    this.expectTop = se.scrollTop;
    this.page = Math.min(this.pages - 1, Math.floor(se.scrollTop / this.geom.h + 0.001));
  }

  goRect(r) {
    if (!r) return false;
    if (!this.scrolls) {
      this.goPage(this.pageOfRect(r));
      return true;
    }
    this.goScroll(this.pageOfRect(r));
    const { w, px } = this.geom;
    if (this.sideways && (r.left < 0 || r.right > w)) this.doc.documentElement.scrollLeft += r.left < 0 ? r.left - px : Math.min(r.right - w + px, r.left - px);
    return true;
  }

  goTarget(t) {
    t = t || {};
    if (t.last) {
      if (this.scrolls) this.goScroll(1e9);
      else this.goPage(this.pages - 1);
      return;
    }
    if (t.hash) {
      const el = this.elementFor(t.hash);
      if (el && this.goRect(this.rectOf(el))) return;
    }
    if (t.anchor) {
      const r = this.rectAt(t.anchor);
      if (r && this.goRect(r)) {
        // The place asked for stays the reader's place until they move, even if this page begins before it.
        this.sticky = { path: t.anchor.path, offset: t.anchor.offset };
        return;
      }
      if (typeof t.anchor.frac === "number") return this.goFrac(t.anchor.frac);
    }
    if (typeof t.frac === "number") return this.goFrac(t.frac);
    if (typeof t.seen === "number") return this.goSeen(t.seen);
    if (t.hit) {
      const range = this.rangeFor(t.hit);
      if (range) {
        this.goRect(range.getClientRects()[0] || range.getBoundingClientRect());
        this.highlight(t.hits || [t.hit], t.hit);
        return;
      }
    }
    this.goPage(t.page || 0);
  }

  goFrac(f) {
    f = Math.max(0, Math.min(1, f));
    if (this.scrolls) {
      const se = this.doc.scrollingElement || this.doc.documentElement;
      this.goScroll(f * Math.max(0, se.scrollHeight - this.geom.h));
    } else {
      this.goPage(Math.min(this.pages - 1, Math.floor(f * this.pages)));
    }
  }

  /** Go to where `f` of the chapter has been read, this page included (what the position slider shows). */
  goSeen(f) {
    if (this.scrolls) {
      const se = this.doc.scrollingElement || this.doc.documentElement;
      this.goScroll(f * se.scrollHeight - this.geom.h);
    } else {
      this.goPage(Math.ceil(f * this.pages - 0.001) - 1);
    }
  }

  elementFor(hash) {
    const d = this.doc;
    if (!hash) return null;
    let el = d.getElementById(hash);
    if (!el) {
      try {
        el = d.querySelector(`[name="${CSS.escape(hash)}"]`);
      } catch {
        el = null;
      }
    }
    return el && this.body.contains(el) ? el : null;
  }

  rectOf(el) {
    const rects = el.getClientRects();
    if (rects.length) return rects[0];
    // An empty anchor: use the next thing that has a box.
    const r = this.doc.createRange();
    r.setStartBefore(el);
    r.setEndAfter(el);
    const b = r.getBoundingClientRect();
    if (b.width || b.height || b.left || b.top) return b;
    for (let n = el.nextSibling || (el.parentNode && el.parentNode.nextSibling); n; n = n.nextSibling) {
      if (n.nodeType === 1 && n.getClientRects().length) return n.getClientRects()[0];
    }
    return el.parentNode && el.parentNode.getClientRects ? el.parentNode.getClientRects()[0] : null;
  }

  async next() {
    await this.settled();
    if (!this.book || !this.item) return;
    this.sticky = null;
    if (this.scrolls) {
      const se = this.doc.scrollingElement || this.doc.documentElement;
      const max = se.scrollHeight - this.geom.h;
      if (se.scrollTop < max - 2) {
        this.goScroll(Math.min(max, se.scrollTop + this.geom.h - 40));
        this.emit("page");
        return;
      }
    } else if (this.page < this.pages - 1) {
      this.goPage(this.page + 1);
      this.emit("page");
      return;
    }
    if (this.spine < this.book.spine.length - 1) {
      await this.display(this.spine + 1, { page: 0 }, "page");
    } else if (this.hooks.onEnd) {
      this.hooks.onEnd();
    }
  }

  async prev() {
    await this.settled();
    if (!this.book || !this.item) return;
    this.sticky = null;
    if (this.scrolls) {
      const se = this.doc.scrollingElement || this.doc.documentElement;
      if (se.scrollTop > 2) {
        this.goScroll(Math.max(0, se.scrollTop - this.geom.h + 40));
        this.emit("page");
        return;
      }
    } else if (this.page > 0) {
      this.goPage(this.page - 1);
      this.emit("page");
      return;
    }
    if (this.spine > 0) {
      await this.display(this.spine - 1, { last: true }, "page");
    }
  }

  async nextChapter() {
    if (this.book && this.spine < this.book.spine.length - 1) await this.display(this.spine + 1, { page: 0 });
  }

  async prevChapter() {
    await this.settled();
    if (!this.book) return;
    if (this.page > 0 || this.scrolled()) await this.display(this.spine, { page: 0 });
    else if (this.spine > 0) await this.display(this.spine - 1, { page: 0 });
  }

  scrolled() {
    const se = this.doc.scrollingElement || this.doc.documentElement;
    return this.scrolls && se.scrollTop > 2;
  }

  /** Is a scrolling chapter at its end (`d` above 0) or at its start? */
  atEdge(d) {
    const se = this.doc.scrollingElement || this.doc.documentElement;
    return d > 0 ? se.scrollTop >= se.scrollHeight - this.geom.h - 2 : se.scrollTop <= 2;
  }

  async chapterStart() {
    await this.display(this.spine, { page: 0 });
  }

  async chapterEnd() {
    await this.display(this.spine, { last: true });
  }

  /** Go to "path#hash" inside the book. Returns false when the book has no such file. */
  async goTo(path, hash = "") {
    const i = this.book.spineIndexOf(path);
    if (i < 0) return false;
    return this.display(i, hash ? { hash } : { page: 0 });
  }

  async follow(target) {
    const at = target.indexOf("#");
    const path = at < 0 ? target : target.slice(0, at);
    const hash = at < 0 ? "" : target.slice(at + 1);
    const here = this.location();
    const ok = await this.goTo(path || this.book.spine[this.spine].path, hash);
    if (ok && here) {
      this.history.push(here);
      if (this.history.length > 50) this.history.shift();
      this.emit();
    }
    if (!ok && this.hooks.onLink) this.hooks.onLink({ missing: target });
  }

  async back() {
    const loc = this.history.pop();
    if (!loc) return;
    await this.display(loc.spine, { anchor: loc });
  }

  async goToFraction(f) {
    // f over the whole book, by the size of its files.
    const book = this.book;
    const at = Math.max(0, Math.min(1, f)) * book.totalSize;
    let i = book.spine.findIndex((s) => at <= s.start + s.size);
    if (i < 0) i = book.spine.length - 1;
    const s = book.spine[i];
    await this.display(i, { seen: (at - s.start) / s.size });
  }

  // ------------------------------------------------------------ positions

  textNodes() {
    if (!this.nodesCache) this.nodesCache = textNodes(this.body);
    return this.nodesCache;
  }

  /** The first character shown on the current page, or after it if there is no text on it: { path, offset } from the body. */
  anchor() {
    if (!this.body || !this.item || this.single) return null;
    const d = this.doc;
    const se = d.scrollingElement || d.documentElement;
    const scroll = this.scrolls;
    const start = scroll ? se.scrollTop + 1 : this.page * this.geom.w + 1;
    const end = start + (scroll ? this.geom.h : this.geom.w) - 2;
    const after = (r) => (scroll ? r.bottom + se.scrollTop > start : this.endOf(r) > start);
    const before = (r) => (scroll ? r.top + se.scrollTop < end : this.startOf(r) < end);
    const range = d.createRange();
    let next = null;
    let beyond = 0;
    for (const n of this.textNodes()) {
      if (!n.data.trim()) continue;
      range.selectNodeContents(n);
      const rects = range.getClientRects();
      if (!rects.length || !after(rects[rects.length - 1])) continue;
      if (!before(rects[0])) {
        // The caption or the footer of a table can come before rows that are shown above it.
        next = next || n;
        if (++beyond < 60) continue;
        break;
      }
      next = n;
      break;
    }
    if (next) {
      const n = next;
      let lo = 0;
      let hi = n.data.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        range.setStart(n, mid);
        range.setEnd(n, mid + 1);
        const r = range.getClientRects();
        const box = r.length ? r[r.length - 1] : range.getBoundingClientRect();
        if (after(box)) hi = mid;
        else lo = mid + 1;
      }
      while (lo < n.data.length - 1 && /\s/.test(n.data[lo])) lo++;
      return { path: nodePath(this.body, n), offset: lo };
    }
    return null;
  }

  rectAt(a) {
    if (!a || !this.body) return null;
    const n = nodeAt(this.body, a.path);
    if (!n || n.nodeType !== 3) return null;
    const off = Math.max(0, Math.min(a.offset | 0, n.data.length));
    const r = this.doc.createRange();
    r.setStart(n, off);
    r.setEnd(n, Math.min(n.data.length, off + 1));
    const rects = r.getClientRects();
    return rects.length ? rects[0] : r.getBoundingClientRect();
  }

  /** Where the reader is: spine index, page, pages, fraction of the chapter and of the book, and the anchor. */
  location() {
    if (!this.book || this.spine < 0) return null;
    const s = this.book.spine[this.spine];
    let frac;
    let seen;
    if (this.scrolls) {
      const se = this.doc.scrollingElement || this.doc.documentElement;
      const max = Math.max(1, se.scrollHeight - this.geom.h);
      frac = Math.min(1, se.scrollTop / max);
      seen = se.scrollHeight <= this.geom.h + 2 ? 1 : Math.min(1, (se.scrollTop + this.geom.h) / se.scrollHeight);
      if (se.scrollTop >= max - 2) seen = 1;
    } else {
      frac = this.page / this.pages;
      seen = (this.page + 1) / this.pages;
    }
    const a = this.sticky || this.anchor();
    return {
      spine: this.spine, page: this.page, pages: this.pages, frac,
      progress: Math.min(1, (s.start + seen * s.size) / this.book.totalSize),
      path: a ? a.path : "", offset: a ? a.offset : 0,
      atEnd: this.spine === this.book.spine.length - 1 && seen >= 1,
    };
  }

  emit(kind = "move") {
    if (this.hooks.onChange) this.hooks.onChange(this.location(), kind);
  }

  /** The page of an element in the current chapter (for the table of contents), or -1. */
  pageOfHash(hash) {
    const el = this.elementFor(hash);
    const r = el && this.rectOf(el);
    if (!r) return -1;
    if (this.scrolls) return Math.floor(this.pageOfRect(r) / this.geom.h);
    return this.pageOfRect(r);
  }

  currentY() {
    const se = this.doc.scrollingElement || this.doc.documentElement;
    return se.scrollTop;
  }

  // ---------------------------------------------------------- highlights

  rangeFor(hit) {
    const nodes = this.textNodes();
    const a = nodes[hit.start[0]];
    const b = nodes[hit.end[0]];
    if (!a || !b) return null;
    const r = this.doc.createRange();
    try {
      r.setStart(a, Math.min(hit.start[1], a.data.length));
      r.setEnd(b, Math.min(hit.end[1], b.data.length));
    } catch {
      return null;
    }
    return r;
  }

  highlight(hits, current) {
    this.clearHighlight();
    const win = this.win;
    if (!win || !win.CSS || !win.CSS.highlights || typeof win.Highlight !== "function") return;
    const all = [];
    let cur = null;
    for (const h of hits) {
      const r = this.rangeFor(h);
      if (!r) continue;
      if (h === current) cur = r;
      else all.push(r);
    }
    if (all.length) win.CSS.highlights.set("quire-search", new win.Highlight(...all));
    if (cur) win.CSS.highlights.set("quire-hit", new win.Highlight(cur));
  }

  clearHighlight() {
    const win = this.win;
    if (win && win.CSS && win.CSS.highlights) win.CSS.highlights.clear();
  }
}
