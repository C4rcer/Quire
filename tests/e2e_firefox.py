"""End-to-end test of Quire in a real Firefox (Selenium + geckodriver).

  python tests/make_fixtures.py       (once; the files are in the repo)
  python tools/release.py build
  python tests/e2e_firefox.py [main] [books] [link] [phone]

Installs the built zip (extracted, by path) as a temporary add-on in throwaway
headless, muted profiles. Books are opened the way a user opens them: the file
picker, a drop, the link menu and the link field. tests/server.py serves the
files and logs every request, which is how the tests know a book never made
Firefox fetch anything.

Sessions (all run when none is named):
  main    the toolbar button, the library, the reader with the made-up EPUB 3
          book: the sandbox (nothing runs, nothing loads), pages, keys, the
          mouse wheel, clicks on the page, links inside and outside the book,
          the table of contents, search, every display setting, where you are
          kept across reopening and reloading, the obfuscated font, Ko-fi and
          the other add-ons
  books   the EPUB 2 book (NCX, entities, ISO-8859-1, a broken file), both
          Project Gutenberg editions of Alice, fixed layout, right-to-left,
          DRM and files that are not books, several files at once, a drop,
          remove, a file whose stored copy is gone
  link    the real link menu and Firefox's real permission prompt (no, then
          yes), the "Open from a link" field, redirects, a site with a
          cookie, wrong answers, and giving a site back
  phone   every view laid out 360 px wide, nothing sticking out sideways
"""
import base64
import hashlib
import json
import shutil
import sys
import tempfile
import time
import zipfile
from pathlib import Path

from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.common.actions.wheel_input import ScrollOrigin
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import make_fixtures  # noqa: E402
import server  # noqa: E402
from harness import APP, EXT, FIX, WIDGET_ID, Fx, check, latest_zip, results, wait  # noqa: E402
from shared_checks import check_milestone_card, check_more_addons  # noqa: E402

PORT = 8975
BOOKS = f"http://books.quire.test:{PORT}"
OTHER = f"http://other.quire.test:{PORT}"
ST = server.STATE
EPUB3 = FIX / "quire-epub3.epub"
EPUB2 = FIX / "quire-epub2.epub"
ALICE3 = FIX / "gutenberg" / "pg11.epub3.images.epub"
ALICE2 = FIX / "gutenberg" / "pg11.epub.images.epub"


def sha256(p):
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()[:32]


def open_file(fx, path, timeout=15):
    """Open a file with the picker, and wait for the reader (or a message)."""
    fx.upload(path)
    return wait(lambda: (fx.where()["view"] == "reader" and fx.ready() and fx.where()["hash"].startswith("#book="))
                or (not fx.js("return document.getElementById('libMsg').hidden") and not fx.js("return document.getElementById('libMsg').textContent.endsWith('...')")), timeout)


def lib_msg(fx):
    return fx.js("const m = document.getElementById('libMsg'); return m.hidden ? '' : m.textContent;")


def to_library(fx):
    fx.js("location.hash = ''")
    wait(lambda: fx.where()["view"] == "library" and fx.ready(), 10)


def first_visible_para(fx):
    """The id of the first paragraph that shows on the page now."""
    return fx.frame("""
      const w = doc.documentElement.clientWidth, h = f.clientHeight;
      for (const p of doc.querySelectorAll('p[id], h1, h2[id]')) {
        for (const r of p.getClientRects()) if (r.right > 2 && r.left < w - 2 && r.bottom > 2 && r.top < h - 2 && r.width > 0) return p.id || p.textContent.slice(0, 30);
      }
      return null;""")


def para_visible(fx, pid):
    return fx.frame("""
      const p = doc.getElementById(arguments[0]); if (!p) return null;
      const w = doc.documentElement.clientWidth, h = f.clientHeight;
      return [...p.getClientRects()].some((r) => r.right > 2 && r.left < w - 2 && r.bottom > 2 && r.top < h - 2 && r.width > 0);""", pid)


def set_display(fx, setting, value):
    fx.js("if (document.getElementById('displayPanel').hidden) document.getElementById('displayBtn').click();")
    fx.d.find_element(By.CSS_SELECTOR, f'.seg[data-setting="{setting}"] button[data-value="{value}"]').click()
    time.sleep(0.4)


def chapter_of(fx):
    return fx.frame("const h = doc.querySelector('h1'); return h ? h.textContent : '';")


def toc_click(fx, label):
    fx.js("if (document.getElementById('tocPanel').hidden) document.getElementById('tocBtn').click();")
    link = [a for a in fx.d.find_elements(By.CSS_SELECTOR, "#tocList a") if a.text.strip() == label]
    if not link:
        return False
    link[0].click()
    time.sleep(0.6)
    return True


def search(fx, q):
    fx.js("if (document.getElementById('searchPanel').hidden) document.getElementById('searchBtn').click();")
    box = fx.d.find_element(By.ID, "q")
    box.clear()
    box.send_keys(q, Keys.ENTER)
    wait(lambda: fx.js("const t = document.getElementById('searchInfo').textContent; return t && !t.includes('...') ? t : null"), 20)
    return fx.js("""return { info: document.getElementById('searchInfo').textContent,
      hits: [...document.querySelectorAll('#results a')].map((a) => a.textContent),
      groups: [...document.querySelectorAll('#results li.group')].map((l) => l.textContent) };""")


def highlight(fx):
    """The search highlights in the book frame: how many ranges, and whether the current one is on the page."""
    return fx.frame("""
      const hl = win.CSS.highlights; const cur = hl.get('quire-hit'); const rest = hl.get('quire-search');
      let on = null, text = null;
      if (cur) { const r = [...cur][0]; const b = r.getClientRects()[0]; text = r.toString();
        on = b.left >= 0 && b.left < doc.documentElement.clientWidth && b.top >= 0 && b.top < f.clientHeight; }
      return { current: cur ? cur.size : 0, others: rest ? rest.size : 0, on, text };""")


def frame_style(fx, sel, prop):
    return fx.frame("const e = doc.querySelector(arguments[0]); return e ? getComputedStyle(e)[arguments[1]] : null;", sel, prop)


def narrow(fx, hash_, width=360):
    """Lay out Quire's page `width` CSS px wide, as on a phone, in a frame. Returns how far it sticks out sideways."""
    return fx.api("""
      const [hash, width] = arguments;
      const f = document.createElement("iframe");
      f.style.cssText = "position:fixed;left:0;top:0;border:0;z-index:99;height:760px;width:" + width + "px";
      const loaded = new Promise((r) => f.addEventListener("load", r, { once: true }));
      f.src = "/app/app.html" + hash;
      document.body.append(f);
      try {
        await loaded;
        const d = f.contentDocument;
        for (let i = 0; i < 100 && d.body.dataset.ready !== "1"; i++) await new Promise((r) => setTimeout(r, 100));
        await new Promise((r) => setTimeout(r, 700));
        const root = d.documentElement;
        const over = [...d.querySelectorAll('body *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && r.right > width + 1; })
          .map((e) => e.id || e.className || e.localName).slice(0, 5);
        const book = d.getElementById('page');
        let bookOver = null;
        if (!d.getElementById('reader').hidden) {
          const bd = book.contentDocument;
          bookOver = bd.body ? getComputedStyle(bd.body).columnWidth : null;
        }
        return { ready: d.body.dataset.ready === "1", width: f.contentWindow.innerWidth, over: root.scrollWidth - root.clientWidth,
                 wide: over, view: d.body.dataset.view, bookCol: bookOver, frameW: book.clientWidth };
      } finally {
        f.remove();
      }""", hash_, width)


# =================================================================== main

def session_main(unpacked):
    fx = Fx(unpacked)
    try:
        ST.clear()
        man = json.loads((Path(unpacked) / "manifest.json").read_text(encoding="utf-8"))
        gecko = man["browser_specific_settings"]["gecko"]
        check("permissions at install: storage and menus only, no site access",
              man["permissions"] == ["storage", "menus"] and "host_permissions" not in man and "<all_urls>" not in json.dumps(man),
              man["permissions"])
        check("site access is optional, asked one site at a time", man.get("optional_host_permissions") == ["*://*/*"])
        check("no data collected (data_collection_permissions: none)", gecko["data_collection_permissions"] == {"required": ["none"]})
        check("offered on Firefox for Android too (gecko_android)", "gecko_android" in man["browser_specific_settings"])
        csp = man["content_security_policy"]["extension_pages"]
        check("its own CSP: scripts only from the add-on, pictures and fonts from the add-on, blob: and data:",
              "script-src 'self'" in csp and "img-src 'self' blob: data:" in csp and "object-src 'none'" in csp and "upgrade-insecure-requests" not in csp)

        # ------------------------------------------------ toolbar button
        start = len(fx.d.window_handles)
        where = fx.chrome("""
          const item = document.getElementById(arguments[0]);
          if (!item) return 'none';
          (item.querySelector('.unified-extensions-item-action-button') || item).click();
          return item.closest('#nav-bar') ? 'nav-bar' : 'elsewhere';""", WIDGET_ID)
        check("the toolbar button is on the toolbar from the start", where == "nav-bar", where)
        wait(lambda: len(fx.d.window_handles) > start, 5)
        handles = fx.d.window_handles
        check("the toolbar button opens Quire's library in a tab", len(handles) == start + 1, len(handles))
        fx.d.switch_to.window(handles[-1])
        fx.ready()
        check("that tab is the library, empty, with an invitation to open a file",
              fx.d.current_url.startswith(APP) and fx.js("return !document.getElementById('intro').hidden && document.getElementById('shelf').hidden"))
        lib_tab = handles[-1]
        fx.d.switch_to.window(fx.main)
        fx.chrome("gBrowser.selectedTab = gBrowser.tabs[0];")
        fx.chrome("const i = document.getElementById(arguments[0]); (i.querySelector('.unified-extensions-item-action-button') || i).click();", WIDGET_ID)
        time.sleep(1.2)
        fx.d.switch_to.window(lib_tab)
        tabs = fx.tabs()
        check("pressing it again goes back to the open library instead of opening another",
              len(fx.d.window_handles) == start + 1 and sum(1 for t in tabs if t["url"].startswith(APP)) == 1
              and any(t["active"] and t["url"].startswith(APP) for t in tabs), tabs)
        if len(fx.d.window_handles) > 1:
            fx.d.close()
        fx.d.switch_to.window(fx.main)

        # ------------------------------------------------- open a book
        fx.open_app()
        check("Ko-fi pill in the header", fx.js("return document.querySelector('.topbar a[data-support]').href") == "https://ko-fi.com/carcer7378/" or
              fx.js("return document.querySelector('.topbar a[data-support]').href") == "https://ko-fi.com/carcer7378")
        open_file(fx, EPUB3)
        w = fx.where()
        bid = sha256(EPUB3)
        check("opening an EPUB 3 file shows it in the reader", w["view"] == "reader" and w["hash"] == "#book=" + bid, w)
        check("the title comes from the package (the main title, not the subtitle)",
              fx.js("return document.getElementById('bookTitle').textContent") == "The Lantern Keeper\u2019s Almanac")
        check("it starts on the first page of the reading order (the cover)", w["chap"] == "Cover" and fx.frame("return !!doc.querySelector('.cover img')"))
        cover_src = fx.frame("return doc.querySelector('.cover img').src")
        check("the cover picture is loaded from a blob: URL", cover_src.startswith("blob:moz-extension://") and fx.frame("return doc.querySelector('.cover img').naturalWidth") == 60, cover_src)
        rec = fx.books().get(bid) or {}
        check("the book is kept in the library: title, both authors, language, file name",
              rec.get("title") == "The Lantern Keeper\u2019s Almanac" and rec.get("creators") == ["Ada Quill", "Ben Marsh"]
              and rec.get("language") == "en" and rec.get("fileName") == "quire-epub3.epub" and rec.get("hasCover") is True, rec)
        kept = fx.api("""const db = await new Promise((r, j) => { const q = indexedDB.open('quire'); q.onsuccess = () => r(q.result); q.onerror = j; });
          const row = await new Promise((r) => { const t = db.transaction('files').objectStore('files').get(arguments[0]); t.onsuccess = () => r(t.result); });
          db.close();
          return row ? { size: row.blob.size, cover: row.cover ? row.cover.type : null } : null;""", bid)
        check("the file itself and a cover picture are kept on this device (IndexedDB)",
              kept and kept["size"] == EPUB3.stat().st_size and kept["cover"] == "image/jpeg", kept)

        # ------------------------------------------------- the sandbox
        fx.key("ArrowRight")
        wait(lambda: fx.where()["chap"].startswith("Chapter One"), 5)
        time.sleep(0.6)
        w = fx.where()
        check("the next page after the cover is chapter one", chapter_of(fx).startswith("Chapter One"), w)
        check("the book frame is sandboxed with scripts off",
              fx.js("return document.getElementById('page').getAttribute('sandbox')") == "allow-same-origin")
        check("the book frame has its own CSP: blob: and data: only",
              "default-src 'none'" in (fx.frame("return doc.querySelector('meta[http-equiv]').content") or ""))
        check("the book's script did not run (the page title and the reader are untouched)",
              fx.js("return document.body.dataset.pwned") is None and "RAN" not in fx.js("return document.title")
              and "RAN" not in (fx.frame("return doc.title") or ""))
        check("script, iframe, object and meta refresh are not in the shown chapter",
              fx.frame("return doc.body.querySelectorAll('script, iframe, object, embed, meta').length") == 0
              and fx.frame("return doc.head.querySelectorAll('script, meta[http-equiv=refresh]').length") == 0)
        check("event handlers are taken off (onload, onerror) and javascript: links lose their address",
              fx.frame("return doc.getElementById('map1').getAttributeNames().filter((n) => n.startsWith('on')).length") == 0
              and fx.frame("return doc.getElementById('evil').hasAttribute('href')") is False)
        fx.frame("doc.getElementById('evil').click();")
        time.sleep(0.3)
        check("clicking the javascript: link does nothing", "RAN" not in fx.js("return document.title") and fx.where()["chap"].startswith("Chapter One"))
        check("the book's own picture shows (from a blob: URL), the remote one does not load",
              fx.frame("const i = doc.getElementById('map1'); return i.src.startsWith('blob:') && i.naturalWidth === 40")
              and fx.frame("return [...doc.images].filter((i) => i.alt === 'remote').every((i) => i.naturalWidth === 0)"))
        check("a background picture from the book's style sheet is pointed at a blob: URL",
              (frame_style(fx, ".paper", "backgroundImage") or "").startswith('url("blob:moz-extension://'))
        check("a style sheet pulled in with @import is applied (heading color from base.css)",
              frame_style(fx, "h1", "color") == "rgb(0, 0, 170)", frame_style(fx, "h1", "color"))
        time.sleep(1.5)
        tracked = ST.requests(host="tracker.quire.test")
        check("nothing in the book was fetched: no remote picture, style picture, frame, object, script or refresh",
              tracked == [] and ST.requests() == [], [(r["host"], r["path"]) for r in ST.requests()])

        # ---------------------------------------------------- pages
        w = fx.where()
        pages = int(w["text"].split(" of ")[1].split(" ")[0])
        check("chapter one is laid out as several pages", pages >= 3 and w["text"].startswith("Page 1 of"), w["text"])
        check("in a wide window two columns show side by side", float((frame_style(fx, "body", "columnWidth") or "0px")[:-2]) < w["w"] / 2)
        fx.key("ArrowRight")
        time.sleep(0.3)
        w2 = fx.where()
        check("Right arrow: next page, the frame moves one page width", w2["page"] == 1 and w2["left"] == w2["w"], w2)
        fx.key(" ")
        time.sleep(0.3)
        check("Space: next page", fx.where()["page"] == 2)
        fx.key(" ", shift=True)
        time.sleep(0.3)
        check("Shift+Space: previous page", fx.where()["page"] == 1)
        fx.key("PageDown")
        time.sleep(0.3)
        check("Page Down: next page", fx.where()["page"] == 2)
        fx.key("ArrowLeft")
        fx.key("ArrowLeft")
        time.sleep(0.3)
        check("Left arrow: previous page", fx.where()["page"] == 0)
        # Real input: keys typed into the book, a wheel turn and clicks on the page's edges.
        frame_el = fx.d.find_element(By.ID, "page")
        ActionChains(fx.d).move_to_element_with_offset(frame_el, 0, 0).click().perform()  # the middle of the page: no page turn
        time.sleep(0.4)
        check("a click in the middle of the page does not turn it", fx.where()["page"] == 0)
        ActionChains(fx.d).send_keys(Keys.ARROW_RIGHT).perform()
        time.sleep(0.4)
        check("real key presses inside the book turn the page", fx.where()["page"] == 1, fx.where())
        ActionChains(fx.d).scroll_from_origin(ScrollOrigin.from_element(frame_el), 0, 300).perform()
        time.sleep(0.5)
        check("a turn of the mouse wheel turns one page", fx.where()["page"] == 2, fx.where())
        size = frame_el.size
        ActionChains(fx.d).move_to_element_with_offset(frame_el, int(size["width"] * 0.4), 0).click().perform()
        time.sleep(0.4)
        check("a click near the right edge turns to the next page", fx.where()["page"] == 3, fx.where())
        ActionChains(fx.d).move_to_element_with_offset(frame_el, -int(size["width"] * 0.4), 0).click().perform()
        time.sleep(0.4)
        check("a click near the left edge goes back a page", fx.where()["page"] == 2, fx.where())
        fx.key("End")
        time.sleep(0.4)
        last = fx.where()
        check("End: the last page of the chapter", last["page"] == pages - 1 and para_visible(fx, "ch1-end"), last)
        check("the last page scrolls fully into place (not short by the margin)",
              abs(last["left"] - (pages - 1) * last["w"]) < 2 and last["sw"] >= pages * last["w"], last)
        fx.key("ArrowRight")
        wait(lambda: chapter_of(fx).startswith("Chapter Two"), 5)
        check("the next page after a chapter's last is the next chapter's first",
              chapter_of(fx).startswith("Chapter Two") and fx.where()["page"] == 0)
        fx.key("ArrowLeft")
        wait(lambda: chapter_of(fx).startswith("Chapter One"), 5)
        time.sleep(0.3)
        check("the page before a chapter's first is the previous chapter's last",
              fx.where()["page"] == pages - 1 and para_visible(fx, "ch1-end"), fx.where())
        fx.key("Home")
        time.sleep(0.3)
        check("Home: the first page of the chapter", fx.where()["page"] == 0)
        fx.key("]")
        wait(lambda: chapter_of(fx).startswith("Chapter Two"), 5)
        check("]: next chapter", chapter_of(fx).startswith("Chapter Two"))
        fx.key("]")
        wait(lambda: chapter_of(fx).startswith("Kapitel"), 5)
        check("a file the package lists but the zip does not have is skipped", chapter_of(fx).startswith("Kapitel drei"))
        check("a stored (not deflated) file whose name has a space and a non-ASCII letter opens",
              fx.frame("return doc.getElementById('umlaut').textContent").startswith("Der Weg f\u00fchrt"))
        check("an SVG <image> inside the chapter is pointed at the book's picture",
              (fx.frame("return doc.querySelector('#svgpic image').getAttributeNS('http://www.w3.org/1999/xlink', 'href')") or "").startswith("blob:"))
        check("the chapter's language is set on the frame (for hyphenation)", fx.frame("return doc.documentElement.lang") == "de")
        fx.key("[")
        wait(lambda: chapter_of(fx).startswith("Chapter Two"), 5)
        check("[: previous chapter", chapter_of(fx).startswith("Chapter Two"))

        # ---------------------------------------------------- links
        toc_click(fx, "Chapter One: The Lighthouse")
        fx.key("Escape")
        before = fx.where()
        fx.d.switch_to.frame(fx.d.find_element(By.ID, "page"))
        fx.d.find_element(By.ID, "toSection").click()  # a real click inside the sandboxed frame
        fx.d.switch_to.default_content()
        wait(lambda: chapter_of(fx).startswith("Chapter Two"), 5)
        time.sleep(0.4)
        check("a link to another chapter's heading goes to that chapter, on the page with the heading",
              chapter_of(fx).startswith("Chapter Two") and fx.visible("section-2b") and fx.where()["page"] > 0, fx.where())
        check("the frame itself never navigated (still the reader's document)",
              fx.frame("return doc.getElementById('quire-user') !== null && win.location.href") == "about:srcdoc")
        check("a Back button shows after following a link", fx.js("return !document.getElementById('backLinkBtn').hidden"))
        fx.d.find_element(By.ID, "backLinkBtn").click()
        wait(lambda: chapter_of(fx).startswith("Chapter One"), 5)
        time.sleep(0.3)
        check("Back returns to the page the link was on", fx.where()["page"] == before["page"] and fx.visible("toSection"), fx.where())
        handles = len(fx.d.window_handles)
        fx.d.switch_to.frame(fx.d.find_element(By.ID, "page"))
        fx.d.find_element(By.ID, "outside").click()
        fx.d.switch_to.default_content()
        wait(lambda: len(fx.d.window_handles) > handles, 5)
        wait(lambda: ST.requests(host="outside.quire.test", path="/hello"), 5)
        tabs = fx.tabs()
        check("a link to a web site opens in a new tab in front (the site is loaded there), the book stays",
              len(tabs) == 2 and tabs[1]["active"] and ST.requests(host="outside.quire.test", path="/hello") and fx.where()["view"] == "reader", tabs)
        for h in fx.d.window_handles:
            if h != fx.main:
                fx.d.switch_to.window(h)
                fx.d.close()
        fx.d.switch_to.window(fx.main)
        fx.frame("doc.getElementById('noteref').click();")
        wait(lambda: fx.frame("return !!doc.getElementById('n1')"), 5)
        check("a note link opens the note, even though the note is outside the linear reading order",
              fx.visible("n1") is True and wait(lambda: fx.js("return !document.getElementById('backLinkBtn').hidden"), 3))
        fx.js("document.getElementById('backLinkBtn').click()")
        wait(lambda: chapter_of(fx).startswith("Chapter One"), 5)

        # ------------------------------------------------------ TOC
        fx.key("t")
        toc = fx.js("return [...document.querySelectorAll('#tocList a')].map((a) => [a.textContent, a.closest('ol').parentElement.closest('li') ? 1 : 0, a.classList.contains('none')]);")
        check("T opens the contents, nested as in the book's nav document",
              [t[0] for t in toc] == ["Cover", "Part One", "Chapter One: The Lighthouse", "Chapter Two: The Harbour", "The harbour wall",
                                      "Part Two", "Kapitel drei: \u00dcber die Br\u00fccke", "Notes"]
              and [t[1] for t in toc] == [0, 0, 1, 1, 1, 0, 1, 0], toc)
        check("the chapter being read is marked in the contents",
              fx.js("return (document.querySelector('#tocList a.current') || {}).textContent") == "Chapter One: The Lighthouse")
        check("the book's details head the contents (cover, title, authors, publisher)",
              fx.js("return document.getElementById('bookInfo').textContent").startswith("The Lantern Keeper\u2019s AlmanacAda Quill, Ben MarshQuire Test Press")
              and fx.js("return !!document.querySelector('#bookInfo img')"))
        toc_click(fx, "The harbour wall")
        check("a contents entry with a #fragment goes to that heading's page", chapter_of(fx).startswith("Chapter Two") and fx.visible("section-2b"))
        check("the contents then mark that entry", fx.js("return (document.querySelector('#tocList a.current') || {}).textContent") == "The harbour wall")
        check("the chapter name in the bar follows", fx.where()["chap"] == "The harbour wall")
        fx.key("Escape")
        check("Esc closes the panel", fx.js("return document.getElementById('tocPanel').hidden"))

        # --------------------------------------------------- search
        r = search(fx, "lighthouse")
        check("search finds every 'lighthouse' in the book, any case (8 in chapter one, 3 in chapter two)",
              r["info"] == "11 matches" and r["groups"] == ["Chapter One: The Lighthouse", "The harbour wall"], r)
        check("each result shows the words around the match", all("lighthouse" in h.lower() for h in r["hits"]) and len(r["hits"]) == 11)
        fx.d.find_elements(By.CSS_SELECTOR, "#results a")[5].click()
        time.sleep(0.6)
        hl = highlight(fx)
        check("a result goes to its page and marks the match (and the others in that chapter)",
              chapter_of(fx).startswith("Chapter One") and hl["current"] == 1 and hl["others"] == 7 and hl["on"] is True
              and hl["text"].lower() == "lighthouse", hl)
        r = search(fx, "uber")
        check("search ignores accents: 'uber' finds '\u00dcber' and '\u00fcber'", r["info"] == "2 matches", r)
        r = search(fx, "harbour  wall   behind")
        check("search runs across elements and line breaks (a heading and the next paragraph)", r["info"] == "1 match", r)
        fx.d.find_elements(By.CSS_SELECTOR, "#results a")[0].click()
        time.sleep(0.6)
        hl = highlight(fx)
        check("that match is marked across both elements", hl["on"] is True and hl["text"].split() == ["harbour", "wall", "Behind"], hl)
        r = search(fx, "zebra crossing")
        check("no match says so", r["info"] == "Not found in this book.", r)
        fx.key("Escape")
        fx.key("/")
        check("/ opens search with the cursor in the box",
              fx.js("return !document.getElementById('searchPanel').hidden && document.activeElement.id") == "q")
        fx.key("Escape")

        # -------------------------------------------------- display
        toc_click(fx, "Chapter One: The Lighthouse")
        fx.key("Escape")
        for _ in range(3):
            fx.key("ArrowRight")
        time.sleep(0.4)
        anchor = first_visible_para(fx)
        pages_before = int(fx.where()["text"].split(" of ")[1].split(" ")[0])
        fx.key("+")
        fx.key("+")
        time.sleep(0.8)
        pages_after = int(fx.where()["text"].split(" of ")[1].split(" ")[0])
        st = fx.store("settings").get("settings") or {}
        check("+ makes the text larger (saved), and the chapter gets more pages",
              st.get("size") == 120 and pages_after > pages_before and fx.frame("return getComputedStyle(doc.documentElement).fontSize") == "19.2px",
              (st, pages_before, pages_after))
        check("after the text size changes, the words that were at the top of the page are still on it",
              anchor and para_visible(fx, anchor), anchor)
        fx.key("-")
        fx.key("-")
        time.sleep(0.6)
        check("- makes it smaller again", (fx.store("settings").get("settings") or {}).get("size") == 100 and para_visible(fx, anchor))
        set_display(fx, "theme", "dark")
        check("Dark theme: the page and the bars go dark",
              fx.frame("return getComputedStyle(doc.documentElement).backgroundColor") == "rgb(24, 24, 27)"
              and fx.js("return document.getElementById('reader').dataset.theme") == "dark"
              and frame_style(fx, "p", "color") == "rgb(217, 217, 222)", frame_style(fx, "p", "color"))
        set_display(fx, "theme", "sepia")
        check("Sepia theme", fx.frame("return getComputedStyle(doc.documentElement).backgroundColor") == "rgb(246, 239, 223)")
        set_display(fx, "theme", "light")
        set_display(fx, "font", "sans")
        check("Sans font replaces the book's font", "system-ui" in (frame_style(fx, "p", "fontFamily") or ""))
        set_display(fx, "font", "book")
        fx.d.find_element(By.CSS_SELECTOR, "#lineHeight option[value='2']").click()
        time.sleep(0.5)
        lh = frame_style(fx, "p", "lineHeight")
        check("line spacing 2.0", lh == "32px", lh)
        set_display(fx, "justify", "justify")
        check("justified text", frame_style(fx, "p", "textAlign") == "justify")
        set_display(fx, "margin", "large")
        check("large margins", float(frame_style(fx, "body", "paddingLeft")[:-2]) >= 0.12 * fx.where()["w"] - 1, frame_style(fx, "body", "paddingLeft"))
        fx.d.find_element(By.ID, "spread").click()
        time.sleep(0.5)
        check("with 'two pages side by side' off, one column fills the page",
              float((frame_style(fx, "body", "columnWidth") or "0px")[:-2]) > fx.where()["w"] / 2 or
              # a narrow line length keeps the column under 40em; then the page holds one column of it
              fx.frame("return Math.round(doc.scrollingElement.scrollWidth / doc.documentElement.clientWidth)") >= pages_before)
        check("the words at the top of the page stay on it through all of that", para_visible(fx, anchor), (anchor, first_visible_para(fx)))
        fx.d.find_element(By.ID, "bookStyles").click()
        time.sleep(0.6)
        check("'Use the book's own styles' off drops the publisher's CSS", frame_style(fx, "h1", "color") != "rgb(0, 0, 170)"
              and fx.frame("return doc.querySelectorAll('style[data-book]').length") == 0)
        fx.d.find_element(By.ID, "bookStyles").click()
        time.sleep(0.5)
        check("and on again brings it back", frame_style(fx, "h1", "color") == "rgb(0, 0, 170)")
        set_display(fx, "layout", "scroll")
        w = fx.where()
        check("Scroll layout: the chapter is one long page that scrolls down",
              w["sw"] <= w["w"] + 1 and w["sh"] > w["h"] * 2 and w["text"].endswith("% of the book"), w)
        check("and the place you were at is still in view", para_visible(fx, anchor), (anchor, first_visible_para(fx)))
        top = w["top"]
        fx.key("PageDown")
        time.sleep(0.3)
        check("Page Down scrolls by a screen", fx.where()["top"] > top + w["h"] / 2, fx.where())
        set_display(fx, "layout", "pages")
        fx.js("document.getElementById('resetDisplay').click()")
        time.sleep(0.6)
        st = fx.store("settings").get("settings") or {}
        check("Reset brings back the defaults", st == {"theme": "light", "font": "book", "size": 100, "lineHeight": 1.5, "margin": "medium",
                                                        "layout": "pages", "spread": True, "justify": "book", "bookStyles": True}, st)
        fx.key("Escape")

        # ------------------------------------------- where you are
        toc_click(fx, "Chapter Two: The Harbour")
        fx.key("Escape")
        for _ in range(3):
            fx.key("ArrowRight")
        time.sleep(1.0)
        para = first_visible_para(fx)
        rec = fx.books()[bid]
        check("where you are is saved as you read (file, position in it, progress)",
              rec["pos"]["spine"] == 2 and rec["pos"]["path"] and 0.2 < rec["progress"] < 0.9, rec.get("pos"))
        fx.d.refresh()
        fx.ready()
        time.sleep(0.6)
        check("reloading the tab opens the book at the same place", chapter_of(fx).startswith("Chapter Two") and para_visible(fx, para), (para, first_visible_para(fx)))
        fx.js("document.getElementById('backBtn').click()")
        wait(lambda: fx.where()["view"] == "library" and fx.ready(), 5)
        card = fx.js("""const li = document.querySelector('.book'); return li && { title: li.querySelector('.book-title').textContent,
          author: li.querySelector('.book-author').textContent, pct: (li.querySelector('.pct') || {}).textContent, cover: !!li.querySelector('.cover img') };""")
        check("the library shows the book with its cover, authors and how far you are", card and card["title"] == "The Lantern Keeper\u2019s Almanac"
              and card["author"] == "Ada Quill, Ben Marsh" and card["pct"] and card["pct"].endswith("%") and card["cover"], card)
        fx.d.find_element(By.CSS_SELECTOR, ".book-open").click()
        wait(lambda: fx.where()["view"] == "reader" and fx.ready(), 8)
        time.sleep(0.5)
        check("opening it from the library goes back to the same place", para_visible(fx, para), (para, first_visible_para(fx)))
        fx.d.get("about:blank")
        fx.open_app("book=" + bid)
        time.sleep(0.5)
        check("and so does a new tab on it", para_visible(fx, para))
        fx.js("document.getElementById('scrub').value = 0; document.getElementById('scrub').dispatchEvent(new Event('change'));")
        time.sleep(0.6)
        check("the position slider at 0 goes to the start of the book", fx.where()["chap"] == "Cover")
        fx.js("document.getElementById('scrub').value = 1000; document.getElementById('scrub').dispatchEvent(new Event('change'));")
        time.sleep(0.6)
        check("and at the end to the last part", fx.frame("return !!doc.getElementById('n1')") and fx.where()["text"].endswith("100%"), fx.where())

        # ------------------------------------------------ the font
        out = fx.api("""
          const m = await import('/lib/epub.js');
          const bin = atob(arguments[0]);
          const blob = new Blob([Uint8Array.from(bin, (c) => c.charCodeAt(0))]);
          const book = await m.openBook(blob);
          const u = await book.url('OEBPS/fonts/secret.otf');  // what the style sheet gets
          const bytes = await book.deobfuscate('OEBPS/fonts/secret.otf', await book.zip.bytes('OEBPS/fonts/secret.otf'));
          const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
          book.close();
          return { hash, n: bytes.length, url: u.slice(0, 5), drm: false };""", base64.b64encode(EPUB3.read_bytes()).decode())
        check("an obfuscated font (IDPF) is turned back into the original bytes, and the book is not taken for DRM",
              isinstance(out, dict) and out["hash"] == hashlib.sha256(make_fixtures.FONT_BYTES).hexdigest() and out["url"] == "blob:", out)

        # ------------------------------------------- Ko-fi and friends
        to_library(fx)
        check("the library page has the Support card with Ko-fi", fx.js("return document.querySelector('#support a[data-support]').href").startswith("https://ko-fi.com/carcer7378"))
        check_more_addons(fx.api, self_live=False)
        check_milestone_card(fx.api)
        fx.api("await browser.storage.local.set({ pagesTurned: 500 }); await browser.storage.local.remove('supportNudge');")
        fx.d.refresh()
        fx.ready()
        time.sleep(0.6)
        card = fx.js("const c = document.getElementById('supportCard'); return c.hidden ? null : c.textContent;")
        check("after 500 pages the library thanks you once, asking for a rating", card and card.startswith("You've turned 500 pages with Quire.") and "rating" in card, card)
        fx.api("await browser.storage.local.remove(['pagesTurned', 'supportNudge']);")
        check("during the whole session nothing was fetched but the web page the book's link opened",
              all(r["host"] == "outside.quire.test" for r in ST.requests()),
              [(r["host"], r["path"]) for r in ST.requests()])
    finally:
        fx.quit()


# ================================================================== books

def session_books(unpacked):
    fx = Fx(unpacked)
    try:
        fx.open_app()
        # ---------------------------------------------------- EPUB 2
        open_file(fx, EPUB2)
        check("an EPUB 2 book opens", fx.where()["view"] == "reader" and fx.js("return document.getElementById('bookTitle').textContent") == "Le Petit Livre")
        toc = fx.js("return [...document.querySelectorAll('#tocList a')].map((a) => a.textContent);")
        check("its NCX table of contents is read, nested", toc == ["Premier chapitre", "Deuxi\u00e8me chapitre", "Une section", "Chapitre cass\u00e9"], toc)
        check("XHTML 1.1 named entities show as characters",
              fx.frame("return doc.getElementById('ent').textContent") == "Caf\u00e9\u00a0cr\u00e8me & \u00ab\u00a0tartine\u00a0\u00bb.",
              fx.frame("return doc.getElementById('ent').textContent"))
        fx.key("]")
        wait(lambda: fx.frame("return !!doc.getElementById('latin')"), 5)
        check("a file in ISO-8859-1 (from its XML declaration) is decoded right",
              fx.frame("return doc.getElementById('latin').textContent") == "L'\u00e9t\u00e9 \u00e0 la mer, d\u00e9j\u00e0 fini.")
        fx.key("]")
        wait(lambda: fx.frame("return !!doc.getElementById('broken')"), 5)
        check("a file that is not well-formed XHTML is read as HTML instead of failing",
              fx.frame("return doc.body.textContent").replace("\n", " ").count("texte") == 1 and fx.frame("return doc.querySelectorAll('p').length") >= 2)
        to_library(fx)
        check("the cover named by <meta name=\"cover\"> is used", fx.js("return !!document.querySelector('.book .cover img')"))

        # ------------------------------------------------ Gutenberg
        counts = {}
        for path, kind in ((ALICE3, "EPUB 3"), (ALICE2, "EPUB 2")):
            to_library(fx)
            open_file(fx, path)
            ok = fx.where()["view"] == "reader" and fx.js("return document.getElementById('bookTitle').textContent") == "Alice's Adventures in Wonderland"
            rec = fx.books().get(sha256(path)) or {}
            check(f"Project Gutenberg's {kind} Alice opens, with title and author", ok and rec.get("creators") == ["Lewis Carroll"], rec)
            labels = fx.js("return [...document.querySelectorAll('#tocList a')].map((a) => a.textContent);")
            rabbit = [l for l in labels if "Rabbit-Hole" in l]
            check(f"  its contents list the twelve chapters", sum(1 for l in labels if l.upper().startswith("CHAPTER")) == 12 and rabbit, labels[:6])
            toc_click(fx, rabbit[0])
            fx.key("Escape")
            check(f"  'Down the Rabbit-Hole' opens at its heading", "Rabbit-Hole" in fx.frame("return doc.body.textContent") and fx.where()["chap"] == rabbit[0], fx.where())
            for _ in range(5):
                fx.key("ArrowRight")
            time.sleep(0.4)
            check(f"  and pages turn, on into the next chapter", fx.where()["page"] >= 4 or "Pool of Tears" in fx.where()["chap"], fx.where())
            r = search(fx, "rabbit")
            n = int(r["info"].split()[0]) if r["info"][0].isdigit() else 0
            counts[kind] = n
            check(f"  search finds 'rabbit' all through the book", n > 40 and len(r["groups"]) >= 8, r["info"])
            fx.key("Escape")
        check("both editions find nearly the same number of 'rabbit'", abs(counts.get("EPUB 3", 0) - counts.get("EPUB 2", 1)) <= 5, counts)

        # ------------------------------------------------ fixed layout
        to_library(fx)
        open_file(fx, FIX / "quire-fixed.epub")
        time.sleep(0.5)
        geo = fx.frame("""const b = doc.getElementById('box1'); const r = b.getBoundingClientRect();
          return { r: [r.left, r.top, r.width, r.height], w: doc.documentElement.clientWidth, h: f.clientHeight, bg: getComputedStyle(doc.body).backgroundColor };""")
        s = min(geo["w"] / 600, geo["h"] / 800)
        check("a fixed-layout page is scaled to fit the window, centred",
              abs(geo["r"][2] - 500 * s) < 2 and abs(geo["r"][3] - 700 * s) < 2 and abs(geo["r"][0] - ((geo["w"] - 600 * s) / 2 + 50 * s)) < 2, geo)
        fx.key("ArrowRight")
        wait(lambda: fx.frame("return !!doc.getElementById('box2')"), 5)
        check("the next page of a fixed-layout book is the next file", fx.frame("return getComputedStyle(doc.body).backgroundColor") == "rgb(30, 160, 60)")
        check("and the position reads as page 2 of 3", fx.where()["text"].startswith("2 of 3"), fx.where()["text"])
        fx.key("ArrowRight")
        wait(lambda: fx.frame("return !!doc.querySelector('body.quire-image-page img')"), 5)
        time.sleep(0.4)
        pic = fx.frame("""const i = doc.querySelector('img'); const r = i.getBoundingClientRect();
          return { w: i.naturalWidth, h: r.height, top: r.top, fh: f.clientHeight, src: i.src.slice(0, 5) };""")
        check("a picture in the reading order is shown as a page of its own, fitted and centred",
              pic["w"] == 300 and pic["src"] == "blob:" and abs(pic["h"] - min(pic["fh"], 400)) < 2 and abs(pic["top"] - (pic["fh"] - pic["h"]) / 2) < 2, pic)
        fx.key("ArrowRight")
        time.sleep(0.4)
        check("the last page stays put on Next", fx.where()["text"].startswith("3 of 3"))

        # ------------------------------------------------ right to left
        to_library(fx)
        open_file(fx, FIX / "quire-rtl.epub")
        p0 = fx.where()["page"]
        fx.key("ArrowLeft")
        time.sleep(0.3)
        check("in a right-to-left book the Left arrow goes forward", fx.where()["page"] == p0 + 1, fx.where())
        fx.key("ArrowRight")
        time.sleep(0.3)
        check("and the Right arrow back", fx.where()["page"] == p0)

        # ------------------------------------------ files that are not books
        for name, want in (("quire-drm.epub", "protected with DRM"), ("not-an-epub.epub", "not an EPUB"), ("no-package.epub", "not an EPUB")):
            to_library(fx)
            open_file(fx, FIX / name)
            msg = lib_msg(fx)
            check(f"{name}: says why it can't be opened ({want})", want in msg and fx.where()["view"] == "library", msg)
        n_books = len(fx.books())
        check("none of those were added to the library", n_books == 5, n_books)

        # ---------------------------------------------- several files
        fx.upload(FIX / "second-book.epub", ALICE3)
        wait(lambda: "Added" in lib_msg(fx), 10)
        check("opening two files at once adds both and stays on the library", "Added 2 books" in lib_msg(fx) and fx.where()["view"] == "library", lib_msg(fx))
        check("a file that was already in the library is not added twice", len(fx.books()) == 6)
        # ------------------------------------------------- dropped
        fx.api("""
          const bin = atob(arguments[0]);
          const blob = new Blob([Uint8Array.from(bin, (c) => c.charCodeAt(0))]);
          const dt = new DataTransfer();
          dt.items.add(new File([blob], 'dropped.epub', { type: 'application/epub+zip' }));
          document.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
          window.overlay = !document.getElementById('dropOverlay').hidden;
          document.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));""",
               base64.b64encode((FIX / "second-book.epub").read_bytes()).decode())
        # second-book is already there: the drop opens it
        wait(lambda: fx.where()["view"] == "reader" and fx.ready(), 8)
        check("dropping an EPUB file on the page opens it (with a 'drop here' sign while dragging)",
              fx.js("return window.overlay") is not False and fx.js("return document.getElementById('bookTitle').textContent") == "A Second Book")
        rec = fx.books()[sha256(FIX / "second-book.epub")]
        check("a dropped file keeps its name", rec["fileName"] == "dropped.epub", rec["fileName"])

        # ---------------------------------------- sorting and removing
        to_library(fx)
        fx.d.find_element(By.CSS_SELECTOR, "#sortBy option[value='title']").click()
        time.sleep(0.5)
        titles = fx.js("return [...document.querySelectorAll('.book-title')].map((t) => t.textContent);")
        check("the library sorts by title", titles == sorted(titles, key=str.lower), titles)
        check("the sort order is remembered", fx.store("sortBy").get("sortBy") == "title")
        stats = fx.js("return document.getElementById('libStats').textContent")
        check("the library says how many books and how much space", stats.startswith("6 books, ") and "on this device" in stats, stats)
        rid = sha256(FIX / "second-book.epub")
        btn = fx.d.find_element(By.CSS_SELECTOR, f'.book[data-id="{rid}"] .remove')
        btn.click()
        check("Remove asks once more first", btn.text == "Remove?" and rid in fx.books())
        btn.click()
        wait(lambda: rid not in fx.books(), 4)
        gone = fx.api("""const db = await new Promise((r) => { const q = indexedDB.open('quire'); q.onsuccess = () => r(q.result); });
          const row = await new Promise((r) => { const t = db.transaction('files').objectStore('files').get(arguments[0]); t.onsuccess = () => r(t.result); });
          db.close(); return row === undefined;""", rid)
        check("the second click removes the book, its file and its place", rid not in fx.books() and gone is True
              and not fx.js("return !!document.querySelector('.book[data-id=\"' + arguments[0] + '\"]')", rid))

        # ------------------------------------- stored copy gone, file again
        aid = sha256(ALICE3)
        before = fx.books()[aid]["pos"]
        fx.api("""const db = await new Promise((r) => { const q = indexedDB.open('quire'); q.onsuccess = () => r(q.result); });
          await new Promise((r) => { const t = db.transaction('files', 'readwrite'); t.objectStore('files').delete(arguments[0]); t.oncomplete = r; });
          db.close();""", aid)
        fx.d.refresh()
        fx.ready()
        check("a book whose stored file is gone stays in the list, marked 'Open file again'",
              fx.js("const li = document.querySelector('.book[data-id=\"' + arguments[0] + '\"]'); return li && li.classList.contains('gone') && li.textContent.includes('Open file again');", aid))
        fx.open_app("book=" + aid)
        check("opening it says to open the file again", "no longer kept on this device" in lib_msg(fx), lib_msg(fx))
        open_file(fx, ALICE3)
        time.sleep(0.4)
        check("opening the same file again brings back the place in it", fx.books()[aid]["pos"]["spine"] == before["spine"]
              and fx.where()["view"] == "reader", (before, fx.books()[aid].get("pos")))
    finally:
        fx.quit()


# =================================================================== link

def menu_labels(fx, css):
    ActionChains(fx.d).context_click(fx.d.find_element(By.CSS_SELECTOR, css)).perform()
    wait(lambda: fx.chrome("return document.getElementById('contentAreaContextMenu').state") == "open", 4)
    labels = fx.chrome("""const cm = document.getElementById('contentAreaContextMenu');
      const out = [...cm.querySelectorAll('menuitem')].filter((i) => !i.hidden && /Quire/.test(i.label || '')).map((i) => i.label);
      cm.hidePopup(); return out;""")
    time.sleep(0.2)
    return labels


def menu_click(fx, css):
    ActionChains(fx.d).context_click(fx.d.find_element(By.CSS_SELECTOR, css)).perform()
    wait(lambda: fx.chrome("return document.getElementById('contentAreaContextMenu').state") == "open", 4)
    return fx.chrome("""const cm = document.getElementById('contentAreaContextMenu');
      const item = [...cm.querySelectorAll('menuitem')].find((i) => !i.hidden && i.label === 'Open EPUB in Quire');
      if (item) { cm.activateItem(item); } else cm.hidePopup();
      return !!item;""")


def prompt(fx):
    return fx.chrome("""const panel = PopupNotifications.panel;
      const n = panel && panel.state === 'open' ? panel.firstElementChild : null;
      if (!n) return null;
      const texts = [...n.querySelectorAll('*')].filter((e) => !e.children.length && e.textContent.trim()).map((e) => e.textContent.trim());
      return { id: n.id, texts: [...new Set(texts)] };""")


def prompt_answer(fx, allow):
    fx.chrome("const n = PopupNotifications.panel.firstElementChild; (arguments[0] ? n.button : n.secondaryButton).click();", allow)


def origins(fx):
    """The sites the add-on holds access to, read from Firefox itself (works whatever page is open)."""
    return sorted(fx.chrome_async("""const done = arguments[arguments.length - 1];
      const { ExtensionPermissions } = ChromeUtils.importESModule("resource://gre/modules/ExtensionPermissions.sys.mjs");
      ExtensionPermissions.get(arguments[0]).then((p) => done(p.origins), (e) => done(["ERR " + e]));""", "quire-epub-reader@c4rcer"))


def session_link(unpacked):
    fx = Fx(unpacked, auto_grant=False)
    try:
        ST.clear()
        fx.open_app()
        check("no site access at the start", origins(fx) == [])
        fx.d.get(f"{BOOKS}/page.html")
        check("the link menu offers 'Open EPUB in Quire' on a link to an .epub file", menu_labels(fx, "#epub3") == ["Open EPUB in Quire"])
        check("and not on other links", menu_labels(fx, "#plain") == [])
        handles = len(fx.d.window_handles)
        check("choosing it", menu_click(fx, "#epub3"))
        p = wait(lambda: prompt(fx), 5)
        check("Firefox asks for that one site only", p and any("books.quire.test" in t for t in p["texts"]), p)
        prompt_answer(fx, False)
        time.sleep(1.0)
        check("answered no: nothing opens, nothing is downloaded, no access is kept",
              len(fx.d.window_handles) == handles and origins(fx) == [] and not ST.requests(path="/fixtures/"), origins(fx))
        menu_click(fx, "#epub3")
        wait(lambda: prompt(fx), 5)
        prompt_answer(fx, True)
        wait(lambda: len(fx.d.window_handles) > handles, 6)
        fx.d.switch_to.window(fx.d.window_handles[-1])
        wait(lambda: fx.where()["view"] == "reader" and fx.ready(), 15)
        check("answered yes: Quire opens next to the page, downloads the book and shows it",
              fx.js("return document.getElementById('bookTitle').textContent") == "The Lantern Keeper\u2019s Almanac", fx.where())
        check("access is now held for that one site", origins(fx) == ["*://books.quire.test/*"], origins(fx))
        rec = fx.books().get(sha256(EPUB3)) or {}
        check("the book is kept in the library under its file name", rec.get("fileName") == "quire-epub3.epub", rec)
        check("the download sent the site's request once, as a GET", [r["method"] for r in ST.requests(path="/fixtures/quire-epub3.epub")] == ["GET"])
        fx.d.close()
        fx.d.switch_to.window(fx.main)
        fx.d.get(f"{BOOKS}/page.html")
        handles = len(fx.d.window_handles)
        menu_click(fx, "#alice")
        wait(lambda: len(fx.d.window_handles) > handles, 6)
        check("a site already allowed is not asked again", prompt(fx) is None)
        fx.d.switch_to.window(fx.d.window_handles[-1])
        wait(lambda: fx.where()["view"] == "reader" and fx.ready(), 15)
        check("a link that forwards to the file on the same site works", fx.js("return document.getElementById('bookTitle').textContent") == "Alice's Adventures in Wonderland")
        fx.d.close()
        fx.d.switch_to.window(fx.main)

        # ------------------------------------------- the link field
        fx.open_app()

        def from_field(url, answer=None, timeout=15):
            box = fx.d.find_element(By.ID, "linkUrl")
            box.clear()
            box.send_keys(url)
            fx.d.find_element(By.ID, "linkGo").click()
            if answer is not None:
                wait(lambda: prompt(fx), 5)
                prompt_answer(fx, answer)
            wait(lambda: (fx.where()["view"] == "reader" and fx.ready()) or (lib_msg(fx) and not lib_msg(fx).endswith("...")), timeout)

        from_field(f"{BOOKS}/notabook.epub")
        check("a link to a web page (not a book) says so", "web page, not to an EPUB file" in lib_msg(fx), lib_msg(fx))
        from_field(f"{BOOKS}/gone.epub")
        check("a missing file says what the site answered", '"404' in lib_msg(fx), lib_msg(fx))
        from_field(f"{BOOKS}/away/book.epub")
        check("a link that forwards to a site without access fails with a hint to download the file",
              "Could not download" in lib_msg(fx) and "another site" in lib_msg(fx), lib_msg(fx))
        from_field("ftp://books.quire.test/book.epub")
        check("only http and https links are taken", "https://" in lib_msg(fx), lib_msg(fx))
        from_field(f"{OTHER}/fixtures/second-book.epub", answer=False)
        check("a new site from the field: Firefox asks; no means no", "without your permission" in lib_msg(fx) and "*://other.quire.test/*" not in origins(fx), lib_msg(fx))
        from_field(f"{OTHER}/fixtures/second-book.epub", answer=True)
        check("yes: the book downloads and opens", fx.js("return document.getElementById('bookTitle').textContent") == "A Second Book")
        fx.open_app()
        from_field(f"{BOOKS}/dl/alice")
        rec = fx.books().get(sha256(ALICE3)) or {}
        check("a download's file name comes from Content-Disposition", rec.get("fileName") == "alice.epub", rec.get("fileName"))
        fx.d.get(f"{BOOKS}/setcookie")
        fx.open_app()
        from_field(f"{BOOKS}/signed.epub")
        check("a file behind a sign-in downloads with the site's cookie", fx.where()["view"] == "reader"
              and any(r["cookie"] and "quire=1" in r["cookie"] for r in ST.requests(path="/signed.epub")),
              ([r["cookie"] for r in ST.requests(path="/signed.epub")], lib_msg(fx)))
        fx.open_app()
        sites = fx.js("return [...document.querySelectorAll('#siteList li')].map((l) => l.firstChild.textContent);")
        check("the library lists the sites Quire may download from", sorted(sites) == ["books.quire.test", "other.quire.test"], sites)
        fx.d.find_element(By.CSS_SELECTOR, "#siteList li button").click()
        time.sleep(0.6)
        left = origins(fx)
        check("and gives one back with one click", len(left) == 1 and fx.js("return document.querySelectorAll('#siteList li').length") == 1, left)
        check("no request in this session went to the tracker", ST.requests(host="tracker.quire.test") == [])
    finally:
        fx.quit()


# ================================================================== phone

def session_phone(unpacked):
    fx = Fx(unpacked)
    try:
        fx.open_app()
        open_file(fx, EPUB3)
        bid = sha256(EPUB3)
        fx.key("ArrowRight")
        time.sleep(0.5)
        to_library(fx)
        out = {
            "library": narrow(fx, ""),
            "reader": narrow(fx, "#book=" + bid),
        }

        def fits(m):
            return isinstance(m, dict) and m.get("ready") is True and m.get("width") == 360 and m.get("over", 99) <= 0 and not m.get("wide")

        check("at a phone's width (360 px) nothing sticks out sideways: library and reader", all(fits(m) for m in out.values()), out)
        check("the reader shows one column on a phone", out["reader"].get("bookCol") and float(out["reader"]["bookCol"][:-2]) > 250, out["reader"])
    finally:
        fx.quit()


SESSIONS = {"main": session_main, "books": session_books, "link": session_link, "phone": session_phone}


def main():
    names = [a for a in sys.argv[1:] if a in SESSIONS] or list(SESSIONS)
    unpacked = Path(tempfile.mkdtemp(prefix="quire-e2e-"))
    with zipfile.ZipFile(latest_zip()) as z:
        z.extractall(unpacked)
    httpd = server.start(PORT)
    try:
        for name in names:
            print(f"\n=== {name}", flush=True)
            n = len(results)
            try:
                SESSIONS[name](unpacked)
            except Exception as e:  # noqa: BLE001
                import traceback
                traceback.print_exc()
                check(f"{name}: session ran to the end", False, repr(e)[:300])
            print(f"--- {name}: {sum(1 for _, ok in results[n:] if ok)}/{len(results) - n}", flush=True)
    finally:
        httpd.shutdown()
        shutil.rmtree(unpacked, ignore_errors=True)
    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    for n in failed:
        print("  FAILED:", n.encode("ascii", "replace").decode())
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
