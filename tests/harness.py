"""Shared plumbing for Quire's real-Firefox tests (Selenium + geckodriver).

One headless, muted Firefox with the built add-on installed from the extracted
zip. geckodriver runs with --allow-system-access so the tests can use the
browser's own UI the way a user does: the toolbar button, the link menu and
the permission prompt.
"""
import json
import os
import sys
import time
from pathlib import Path

from selenium import webdriver
from selenium.webdriver.firefox.options import Options
from selenium.webdriver.firefox.service import Service

ROOT = Path(__file__).resolve().parents[1]
FIX = ROOT / "tests" / "fixtures"
ADDON_ID = "quire-epub-reader@c4rcer"
WIDGET_ID = "quire-epub-reader_c4rcer-browser-action"
UUID = "3f6a2c14-9b7e-4d21-8c35-71e0a4b9d2f6"
EXT = f"moz-extension://{UUID}"
APP = f"{EXT}/app/app.html"
FIREFOX = r"C:\Program Files\Mozilla Firefox\firefox.exe"
HOSTS = ["books.quire.test", "tracker.quire.test", "outside.quire.test", "other.quire.test"]

results = []


def check(name, ok, detail=""):
    results.append((name, bool(ok)))
    line = ("PASS " if ok else "FAIL ") + name + (f"  [{detail}]" if detail != "" and not ok else "")
    print(line.encode("ascii", "replace").decode(), flush=True)


def wait(fn, timeout=8.0, step=0.1):
    end = time.time() + timeout
    last = None
    while time.time() < end:
        try:
            last = fn()
            if last:
                return last
        except Exception:  # noqa: BLE001
            last = None
        time.sleep(step)
    return last


def latest_zip():
    zips = sorted((ROOT / "dist").glob("*.zip"), key=lambda p: p.stat().st_mtime)
    if not zips:
        sys.exit("build first: python tools/release.py build")
    return zips[-1]


class Fx:
    def __init__(self, unpacked, prefs=None, auto_grant=True, size=(1280, 900)):
        os.environ.setdefault("SE_AVOID_STATS", "true")
        opts = Options()
        opts.binary_location = FIREFOX
        opts.add_argument("-headless")
        opts.set_preference("media.volume_scale", "0.0")
        opts.set_preference("extensions.webextensions.uuids", json.dumps({ADDON_ID: UUID}))
        opts.set_preference("network.dns.localDomains", ",".join(HOSTS))
        opts.set_preference("security.notification_enable_delay", 0)
        opts.set_preference("browser.tabs.warnOnClose", False)
        if auto_grant:
            opts.set_preference("extensions.webextOptionalPermissionPrompts", False)
        for k, v in (prefs or {}).items():
            opts.set_preference(k, v)
        self.d = webdriver.Firefox(options=opts, service=Service(service_args=["--allow-system-access"]))
        self.d.set_script_timeout(90)
        self.d.set_window_size(*size)
        self.d.execute("INSTALL_ADDON", {"path": str(unpacked), "temporary": True})
        time.sleep(1.0)
        self.main = self.d.current_window_handle

    def quit(self):
        self.d.quit()

    # ---- pages
    def open_app(self, hash_=""):
        self.d.get(APP + (("#" + hash_) if hash_ else ""))
        return self.ready()

    def ready(self, timeout=15):
        return wait(lambda: self.d.execute_script("return document.body && document.body.dataset.ready === '1'"), timeout)

    def js(self, script, *args):
        return self.d.execute_script(script, *args)

    def api(self, code, *args):
        """Run async code on the page that is open (with the WebExtension API when it is the add-on's page)."""
        return self.d.execute_async_script(
            "const done = arguments[arguments.length - 1];"
            f"(async () => {{ {code} }})().then(done, (e) => done('ERR ' + e));", *args)

    def chrome(self, script, *args):
        with self.d.context("chrome"):
            return self.d.execute_script(script, *args)

    def chrome_async(self, script, *args):
        with self.d.context("chrome"):
            return self.d.execute_async_script(script, *args)

    # ---- the reader
    def frame(self, script, *args):
        """Run code with `doc` (the book frame's document) and `win` (its window) defined."""
        return self.js("const f = document.getElementById('page'); const doc = f.contentDocument; const win = f.contentWindow;" + script, *args)

    def where(self):
        return self.js("""
          const f = document.getElementById('page'); const d = f.contentDocument; const se = d.scrollingElement;
          return { text: document.getElementById('where').textContent, chap: document.getElementById('chapTitle').textContent,
                   page: Number(document.getElementById('where').dataset.page), left: se.scrollLeft, top: se.scrollTop,
                   w: d.documentElement.clientWidth, h: f.clientHeight, sw: se.scrollWidth, sh: se.scrollHeight,
                   hash: location.hash, view: document.body.dataset.view };""")

    def visible(self, el_id):
        """Is the element with this id (in the book frame) on the page shown now?"""
        return self.frame("""
          const el = doc.getElementById(arguments[0]); if (!el) return null;
          const r = el.getClientRects()[0] || el.getBoundingClientRect();
          const w = doc.documentElement.clientWidth, h = f.clientHeight;
          return r.left >= -1 && r.left < w - 1 && r.top >= -1 && r.top < h - 1;""", el_id)

    def key(self, key, shift=False):
        """A key press on the reader page (keydown is what Quire listens to)."""
        self.js("""document.dispatchEvent(new KeyboardEvent('keydown', { key: arguments[0], shiftKey: arguments[1], bubbles: true, cancelable: true }));""", key, shift)

    def upload(self, *paths):
        inp = self.d.find_element("id", "file")
        inp.send_keys("\n".join(str(p) for p in paths))

    def store(self, keys=None):
        return self.api("return await browser.storage.local.get(arguments[0]);", keys)

    def books(self):
        all_ = self.store(None)
        return {k[5:]: v for k, v in all_.items() if k.startswith("book:")}

    def tabs(self):
        return self.api("return (await browser.tabs.query({})).map((t) => ({ id: t.id, url: t.url || '', active: t.active }));")
