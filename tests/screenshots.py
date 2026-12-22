"""Capture the AMO listing screenshots (1280x800) of Quire in a real Firefox.

  python tools/release.py build
  python tests/screenshots.py          (needs selenium + pillow)

Writes store-assets/screenshots/{1-reader,2-library,3-dark-search}.png.
The books are public-domain Project Gutenberg EPUBs: Alice from
tests/fixtures/gutenberg, the rest from tests/demo/books (git-ignored; fetch
them with the commands in the README). Books are added and read the real way
(file picker, page turns, the progress slider); nothing here ships in the add-on.
"""
import shutil
import sys
import tempfile
import time
import zipfile
from pathlib import Path

from PIL import Image
from selenium.webdriver.common.by import By

sys.path.insert(0, str(Path(__file__).resolve().parent))
from harness import FIX, ROOT, Fx, latest_zip, wait  # noqa: E402
import e2e_firefox as E  # noqa: E402

OUT = ROOT / "store-assets" / "screenshots"
DEMO = ROOT / "tests" / "demo" / "books"
W, H = 1280, 800
# 1.25 device pixels per CSS pixel (Firefox only does scales where 60 / scale is a whole number),
# so the page area is 1024x640 CSS pixels: wide enough for a two-page spread.
DPR = 1.25
ALICE = FIX / "gutenberg" / "pg11.epub3.images.epub"
# Books in the library, and how far each has been read (None: added but not opened yet).
SHELF = [
    ("pg1342.epub", "Pride and Prejudice", 0.64),
    ("pg84.epub", "Frankenstein", 0.31),
    ("pg1661.epub", "The Adventures of Sherlock Holmes", 0.12),
    ("pg2701.epub", "Moby Dick", None),
    ("pg345.epub", "Dracula", 0.87),
    ("pg35.epub", "The Time Machine", None),
    ("pg1260.epub", "Jane Eyre", None),
]


def set_viewport(fx, cw, ch):
    """Grow the window until the page area is exactly cw x ch CSS pixels."""
    outer = [cw + 16, ch + 100]
    inner = None
    for _ in range(8):
        fx.d.set_window_size(*outer)
        time.sleep(0.3)
        inner = fx.js("return [innerWidth, innerHeight]")
        if inner == [cw, ch]:
            break
        outer = [outer[0] + cw - inner[0], outer[1] + ch - inner[1]]
    return inner


def shot(fx, name):
    path = OUT / name
    fx.d.save_screenshot(str(path))
    img = Image.open(path).convert("RGB")
    if img.size != (W, H):
        canvas = Image.new("RGB", (W, H), (255, 255, 255))
        canvas.paste(img.crop((0, 0, min(W, img.width), min(H, img.height))), (0, 0))
        img = canvas
    img.save(path)
    print("saved", path.name, img.size)


def open_title(fx, title):
    fx.js("""for (const li of document.querySelectorAll('#books li.book'))
               if (li.querySelector('.book-title').textContent.startsWith(arguments[0])) { li.querySelector('.book-open').click(); return; }""", title)
    wait(lambda: fx.where()["view"] == "reader" and fx.ready() and fx.where()["hash"].startswith("#book="), 15)
    time.sleep(1.2)


def go_fraction(fx, f):
    fx.js("""const s = document.getElementById('scrub'); s.value = String(arguments[0]);
             s.dispatchEvent(new Event('input')); s.dispatchEvent(new Event('change'));""", round(f * 1000))
    time.sleep(1.5)


def main():
    missing = [n for n, _, _ in SHELF if not (DEMO / n).exists()]
    if missing:
        raise SystemExit("missing demo books in tests/demo/books: " + ", ".join(missing))
    unpacked = Path(tempfile.mkdtemp(prefix="quire-shots-"))
    with zipfile.ZipFile(latest_zip()) as z:
        z.extractall(unpacked)
    OUT.mkdir(parents=True, exist_ok=True)
    fx = Fx(unpacked, prefs={
        "layout.css.devPixelsPerPx": str(DPR),
        "ui.systemUsesDarkTheme": 0,
        "layout.css.prefers-color-scheme.content-override": 1,  # light
    })
    try:
        fx.open_app()
        print("viewport:", set_viewport(fx, round(W / DPR), round(H / DPR)))

        # Fill the library: the demo books in one go (several files are added, not opened).
        fx.upload(*[DEMO / n for n, _, _ in SHELF])
        wait(lambda: len(fx.js("return document.querySelectorAll('#books li.book')")) == len(SHELF), 60)
        time.sleep(1)
        for _, title, frac in SHELF:
            if frac is None:
                continue
            open_title(fx, title)
            go_fraction(fx, frac)
            E.to_library(fx)
            time.sleep(0.6)

        # ---- 1: reading Alice, the first chapter with its illustration, as a two-page spread
        E.open_file(fx, ALICE)
        time.sleep(1)
        E.toc_click(fx, "CHAPTER I. Down the Rabbit-Hole") or E.toc_click(fx, "CHAPTER I.")
        fx.key("Escape")
        fx.key("ArrowRight")
        time.sleep(1.5)
        shot(fx, "1-reader.png")

        # ---- 2: the library, last read first
        fx.key("ArrowRight")
        time.sleep(0.8)
        E.to_library(fx)
        fx.js("document.documentElement.scrollTop = 0;")
        time.sleep(1.2)
        shot(fx, "2-library.png")

        # ---- 3: Frankenstein in the dark theme, with a search open
        open_title(fx, "Frankenstein")
        E.set_display(fx, "theme", "dark")
        fx.key("Escape")
        time.sleep(0.4)
        E.search(fx, "lightning")
        links = fx.d.find_elements(By.CSS_SELECTOR, "#results a")
        if links:
            links[0].click()
            time.sleep(1.2)
        fx.js("if (document.getElementById('searchPanel').hidden) document.getElementById('searchBtn').click();")
        time.sleep(0.6)
        shot(fx, "3-dark-search.png")
        E.set_display(fx, "theme", "light")
    finally:
        fx.quit()
        shutil.rmtree(unpacked, ignore_errors=True)


if __name__ == "__main__":
    main()
