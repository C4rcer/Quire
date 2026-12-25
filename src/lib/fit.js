// Makes the boxes of a chapter fit the page.
//
// Quire's pages are columns, and Firefox never breaks some boxes across columns:
// tables, boxes that crop or scroll what is in them, inline blocks, boxes that are
// placed by position. Whatever doesn't fit on the page such a box begins on would
// be out of sight, with nothing to show for it. So when one is taller than a page
// it becomes a plain box here, and a table becomes rows that keep the widths of its
// columns. What is wider than the page, and would run across the text of the next
// one, is brought back to the page's width: boxes, lines, tables, formulas.
//
// All of it goes into the elements' own style attributes, above every rule of the
// book, and is taken back before the next layout. The tree stays as it is, so saved
// places and search results still fit.

import { NS } from "./epub.js";

const ROUNDS = 8; // opening one box can show that the next one inside it is too tall as well
const SMALLEST = 0.6; // how far the text of a wide table shrinks before its words are broken
const SMALLEST_FORMULA = 0.5; // a formula has no words to break

const OPEN = { height: "auto", "max-height": "none" };
const BLOCK = { display: "block", ...OPEN };

const PICTURES = "img, svg, video, audio, canvas";

const px = (v) => parseFloat(v) || 0;

export class Fit {
  constructor(body) {
    this.body = body;
    this.win = body.ownerDocument.defaultView;
    this.was = new Map(); // element -> its style attribute as the book has it
    this.done = new Map(); // element -> what was already changed about it
    this.tooWide = false; // a table or a formula is still wider than the page
  }

  /** Give every element its own style back. */
  undo() {
    for (const [el, style] of this.was) {
      if (style === null) el.removeAttribute("style");
      else el.setAttribute("style", style);
    }
    this.was.clear();
    this.done.clear();
    this.tooWide = false;
  }

  /**
   * Fit everything to columns `w` wide and `h` high (Infinity when the chapter scrolls) in a
   * frame `bottom` high, with `side` of free space beside a column.
   */
  run(page) {
    for (let i = 0; i < ROUNDS; i++) {
      const jobs = this.look(page); // all the measuring first, then all the changes
      if (!jobs.length) return;
      for (const [el, style] of jobs) this.set(el, style);
    }
  }

  set(el, style) {
    if (!el.style) return; // an element of some other XML, not of a web page
    if (!this.was.has(el)) this.was.set(el, el.getAttribute("style"));
    for (const [name, value] of Object.entries(style)) el.style.setProperty(name, value, "important");
  }

  /** Has `what` not been changed about this element yet? */
  first(el, what) {
    const before = this.done.get(el) || "";
    if (before.includes(what)) return false;
    this.done.set(el, before + what);
    return true;
  }

  look({ w, h, side, bottom }) {
    const jobs = [];
    const late = []; // only when nothing else is left to try
    this.tooWide = false;
    // A chapter set as one flex box or grid is not broken into columns either. A title page that fits may stay one.
    const body = this.body;
    if (((h < Infinity && body.scrollHeight > bottom + 1) || body.scrollWidth > body.clientWidth + 1) &&
      this.win.getComputedStyle(body).display !== "block" && this.first(body, "|body")) return [[body, { display: "block" }]];
    for (const el of body.getElementsByTagName("*")) {
      if (el.namespaceURI === NS.svg) continue;
      const box = el.getBoundingClientRect();
      const own = el.clientWidth; // 0 for text-level elements
      const tall = box.height > h + 1 && box.bottom > bottom + 1;
      const wide = (own || widest(el, box, w + side)) > w + side;
      const hides = el.clientHeight > 0 && el.scrollHeight > el.clientHeight + 1;
      const over = own && el.scrollWidth - own;
      if (!tall && !wide && !hides && over < 2) continue;

      const cs = this.win.getComputedStyle(el);
      const placed = cs.position === "absolute" || cs.position === "fixed";
      const scrolls = /auto|scroll/.test(cs.overflowY);
      const crops = scrolls || /hidden|clip/.test(cs.overflowY);
      const cuts = crops && (hides || over > 1) && (scrolls || cutsText(el, cs.direction === "rtl"));
      const runsOut = crops ? cuts && over > 1 : over > side;
      const style = {};

      if ((tall || wide) && cs.writingMode !== "horizontal-tb" && this.first(el, "|vertical")) {
        Object.assign(style, OPEN, { "writing-mode": "horizontal-tb", width: "auto" });
      }
      if (placed && (tall || (cs.position === "fixed" && box.height > bottom + 1)) && this.first(el, "|placed")) {
        Object.assign(style, OPEN, { position: "static", transform: "none" });
      }
      if (crops && (tall || cuts) && this.first(el, "|crops")) {
        Object.assign(style, OPEN, { overflow: "visible", "-webkit-line-clamp": "none" });
        if (cs.display === "block") style.display = "flow-root"; // still holds its floats
        // A title page as high as the window stays as high as the page.
        if (tall && box.height < bottom * 1.25) style["min-height"] = Math.max(0, h - (cs.boxSizing === "border-box" ? 0 : frameOf(cs))) + "px";
      }
      // A table set as a scrolling block, as Markdown tools do: a table again, and then it is made to fit like one.
      if (el.localName === "table" && !/table/.test(cs.display) && (tall || wide || runsOut) && this.hasParts(el) && this.first(el, "|table")) style.display = "table";
      if (tall && /size|strict/.test(cs.contain) && this.first(el, "|contain")) Object.assign(style, OPEN, { contain: "none" });
      if (runsOut && (cs.columnWidth !== "auto" || cs.columnCount !== "auto") && this.first(el, "|columns")) Object.assign(style, OPEN);

      if (el.localName === "math") {
        const k = Math.min(own || w, w) / Math.max(box.width, el.scrollWidth);
        if ((wide || runsOut) && this.first(el, "|formula")) style["font-size"] = px(cs.fontSize) * Math.max(SMALLEST_FORMULA, k * 0.97) + "px";
        else if (wide || runsOut) this.tooWide = true;
      } else if (/^(inline-)?table$/.test(cs.display)) {
        const inFormula = el.localName === "mtable"; // shrinks with all of it
        if (wide && !inFormula && this.first(el, "|squeeze")) this.squeeze(el, cs, box.width, w, jobs);
        else {
          if (wide && !inFormula) this.tooWide = true;
          if (tall && this.first(el, "|rows")) this.rows(el, cs, box, h, jobs);
        }
      } else if (tall && /^inline-/.test(cs.display)) {
        if (this.first(el, "|inline")) style.display = cs.display.slice(7);
      } else if (/^table-/.test(cs.display)) {
        if (tall && !this.inTable(el) && this.first(el, "|part")) style.display = "block";
      } else if (own > w + side && !placed && this.first(el, "|wide")) {
        Object.assign(style, { "max-width": "100%", "min-width": "0", "box-sizing": "border-box" });
      }
      if ((wide || runsOut) && staysWhole(cs) && this.first(el, "|line")) Object.assign(style, staysWhole(cs));
      if (runsOut && /(flex|grid)$/.test(cs.display)) {
        // What stands side by side and can't be that narrow goes one below the other.
        late.push([el, cs.display.endsWith("flex") && cs.flexDirection.startsWith("row") && cs.flexWrap === "nowrap" ? { "flex-wrap": "wrap" } : BLOCK]);
      }
      if (Object.keys(style).length) jobs.push([el, style]);
    }
    return jobs.length ? jobs : late.filter(([el]) => this.first(el, "|beside"));
  }

  /** Does it hold rows, or other parts of a table? */
  hasParts(el) {
    return [...el.children].some((c) => /^table-/.test(this.win.getComputedStyle(c).display));
  }

  /** Does this part of a table stand in one? (On its own, Firefox makes up a table around it.) */
  inTable(el) {
    for (let p = el.parentElement; p; p = p.parentElement) {
      const d = this.win.getComputedStyle(p).display;
      if (/^(inline-)?table$/.test(d)) return true;
      if (!/^table-/.test(d)) return false;
    }
    return false;
  }

  /** The rows of a table with their cells, and the other parts it is made of; nothing of the tables in its cells. */
  parts(table) {
    const out = { rows: [], others: [] };
    const walk = (parent) => {
      for (const el of parent.children) {
        const cs = this.win.getComputedStyle(el);
        if (cs.display === "table-row") {
          const cells = [...el.children].map((cell) => ({ el: cell, cs: this.win.getComputedStyle(cell), box: cell.getBoundingClientRect() }));
          out.rows.push({ el, cells: cells.filter((c) => c.cs.display !== "none") });
        } else if (/^table-(row-group|header-group|footer-group|caption|cell)$/.test(cs.display)) {
          out.others.push({ el, cs });
          if (cs.display.endsWith("group")) walk(el);
        }
      }
    };
    walk(table);
    return out;
  }

  /** A table wider than the page: every column keeps its share, the text gets smaller, and words that still don't fit are broken. */
  squeeze(table, cs, width, w, jobs) {
    const { rows } = this.parts(table);
    let most = { cells: [] };
    for (const row of rows) if (row.cells.length > most.cells.length) most = row;
    const inner = most.cells.reduce((sum, c) => sum + c.el.clientWidth, 0) || width;
    const k = Math.max(0.05, (w - (width - inner)) / inner); // lines and gaps between the cells stay as they are
    const text = Math.max(SMALLEST, k * 0.97); // letters don't shrink as evenly as boxes do: a little more, so that words stay whole
    const style = { width: "100%", "min-width": "0", "overflow-wrap": "anywhere", "font-size": px(cs.fontSize) * text + "px" };
    if (text > k) style.hyphens = "auto";
    jobs.push([table, style]);
    for (const { cells } of rows) {
      for (const c of cells) {
        const cell = { "min-width": "0", "padding-left": px(c.cs.paddingLeft) * k + "px", "padding-right": px(c.cs.paddingRight) * k + "px" };
        if (!(c.el.colSpan > 1)) Object.assign(cell, { "box-sizing": "border-box", width: c.box.width * k + "px" });
        jobs.push([c.el, cell]);
      }
    }
    for (const el of table.getElementsByTagName("*")) {
      const wrapped = staysWhole(this.win.getComputedStyle(el));
      if (wrapped) jobs.push([el, wrapped]);
    }
  }

  /** A table taller than the page: rows of blocks, each as wide as its cell was and in the same place across the page. */
  rows(table, cs, box, h, jobs) {
    const { rows, others } = this.parts(table);
    const rtl = cs.direction === "rtl";
    const from = (b) => (rtl ? -b.right : b.left);
    const to = (b) => (rtl ? -b.left : b.right);
    const [before, after] = rtl ? ["Right", "Left"] : ["Left", "Right"];
    const line = (s, side) => px(s[`border${side}Width`]);
    // Neighbors may share a line: now each has a whole one of its own, laid over the other's.
    const shared = cs.borderCollapse === "collapse";
    const lined = shared && rows.every((r) => r.cells.every((c) => ["Top", "Right", "Bottom", "Left"].every((s) => line(c.cs, s))));
    const style = { ...BLOCK, "box-sizing": "border-box", width: box.width + "px", "break-inside": "auto" };
    if (shared) style.padding = "0";
    if (lined) style.border = "none";
    const edge = from(box) + (lined ? 0 : line(cs, before)) + (shared ? 0 : px(cs[`padding${before}`]));
    const gap = shared ? 0 : px(cs.borderSpacing.split(" ").pop());
    // A footer or a caption that belongs under the table can come first in the book.
    const last = others.filter((o) => (o.cs.display === "table-footer-group" && o.el.nextElementSibling) || (o.cs.display === "table-caption" && o.cs.captionSide === "bottom"));
    if (last.length) Object.assign(style, { display: "flex", "flex-direction": "column" });
    jobs.push([table, style]);
    for (const o of others) jobs.push([o.el, { ...BLOCK, flex: "none", order: last.includes(o) ? "1" : "0" }]);
    for (const row of rows) {
      this.first(row.el, "|beside"); // its cells stay side by side
      const overlap = lined ? Math.min(...row.cells.map((c) => Math.min(line(c.cs, "Top"), line(c.cs, "Bottom")))) : 0;
      jobs.push([row.el, { display: "flex", height: "auto", flex: "none", "margin-bottom": gap - overlap + "px", ...(shared ? {} : { border: "none" }) }]);
      const short = row.el.getBoundingClientRect().height < h;
      let at = edge;
      for (const c of row.cells) {
        const start = from(c.box) - (shared ? line(c.cs, before) / 2 : 0);
        const end = to(c.box) + (shared ? line(c.cs, after) / 2 : 0);
        jobs.push([c.el, {
          ...BLOCK, "box-sizing": "border-box", flex: "none", width: end - start + 0.02 + "px", "max-width": "none", "min-width": "0",
          margin: "0", "margin-inline-start": start - at + "px",
          "align-content": (short && { middle: "center", bottom: "end" }[c.cs.verticalAlign]) || "normal",
        }]);
        at = end;
      }
    }
  }

  /** Is any text or picture cut off, below the page or beside it? */
  cutOff(nodes, { right = Infinity, bottom = Infinity }) {
    const out = (r) => r.bottom > bottom + 1 || r.right > right + 1 || (right < Infinity && r.left < -1);
    return linesOf(this.body, nodes).some(out) || picturesIn(this.body).some(out);
  }
}

/** Are lines or words never broken here? Then how to have them broken where they have to be. */
function staysWhole(cs) {
  const space = { nowrap: "normal", pre: "pre-wrap" }[cs.whiteSpace];
  if (!space && cs.overflowWrap !== "normal") return null;
  return { "overflow-wrap": "anywhere", ...(space && { "white-space": space }) };
}

/** The width of a text-level element: of its longest line, when it goes on on the next page. */
function widest(el, box, limit) {
  return box.width > limit ? Math.max(...[...el.getClientRects()].map((r) => r.width)) : box.width;
}

/** Where every line of the text in a box is. */
function linesOf(el, nodes = textIn(el)) {
  const range = el.ownerDocument.createRange();
  const out = [];
  for (const n of nodes) {
    if (!n.data.trim()) continue;
    range.selectNodeContents(n);
    for (const r of range.getClientRects()) if (r.width > 0) out.push(r);
  }
  return out;
}

function* textIn(el) {
  const walk = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) yield walk.currentNode;
}

function picturesIn(el) {
  return [...el.querySelectorAll(PICTURES)].map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0);
}

/**
 * Does this box crop away something to read: whole lines or pictures below its edge, or the
 * end of what begins in it? Not the edge of a picture, and not text that is hidden on purpose.
 */
function cutsText(el, rtl) {
  if (el.clientHeight < 10 || el.clientWidth < 10) return false;
  const box = el.getBoundingClientRect();
  const left = box.left + el.clientLeft;
  const right = left + el.clientWidth;
  const bottom = box.top + el.clientTop + el.clientHeight;
  const lines = linesOf(el);
  const all = [...lines, ...picturesIn(el)];
  if (all.some((r) => r.height > 0 && r.top > bottom - 1)) return true;
  const gone = (r) => (rtl ? r.right < left + 1 : r.left > right - 1);
  return all.some((r) => !gone(r)) && (lines.some((r) => (rtl ? r.left < left - 2 : r.right > right + 2)) || all.some(gone));
}

function frameOf(cs) {
  return px(cs.paddingTop) + px(cs.paddingBottom) + px(cs.borderTopWidth) + px(cs.borderBottomWidth);
}
