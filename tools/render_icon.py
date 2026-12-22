#!/usr/bin/env python3
"""Render src/icons/icon.svg to store-assets/icon-128.png, the AMO listing icon.

AMO never uses an SVG manifest icon for the listing, so every add-on needs this
PNG. Rendered by a muted headless Firefox, the same engine that draws the
toolbar icon. Needs Selenium (use the test venv): run from the add-on folder:

  python tools/render_icon.py
"""
import base64
import re
import sys
from pathlib import Path

from selenium import webdriver
from selenium.webdriver.firefox.options import Options

SIZE = 128
ROOT = Path.cwd()
SVG = ROOT / "src" / "icons" / "icon.svg"
OUT = ROOT / "store-assets" / "icon-128.png"


def main():
    if not SVG.exists():
        sys.exit("run this from the add-on folder (src/icons/icon.svg not found)")
    svg = SVG.read_text(encoding="utf-8")

    def sized(m):
        tag = re.sub(r'\s(width|height)="[^"]*"', "", m.group(0))
        return tag[:-1] + f' width="{SIZE}" height="{SIZE}">'

    svg = re.sub(r"<svg\b[^>]*>", sized, svg, count=1)
    url = "data:image/svg+xml;base64," + base64.b64encode(svg.encode("utf-8")).decode()
    opts = Options()
    opts.add_argument("-headless")
    opts.set_preference("media.volume_scale", "0.0")
    driver = webdriver.Firefox(options=opts)
    try:
        driver.get("about:blank")
        data = driver.execute_async_script("""
          const [url, size, done] = arguments;
          const img = new Image();
          img.onload = () => {
            const c = document.createElement('canvas');
            c.width = size; c.height = size;
            c.getContext('2d').drawImage(img, 0, 0, size, size);
            done(c.toDataURL('image/png'));
          };
          img.onerror = () => done('ERR');
          img.src = url;
        """, url, SIZE)
    finally:
        driver.quit()
    if not data.startswith("data:image/png;base64,"):
        sys.exit("Firefox could not render src/icons/icon.svg")
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_bytes(base64.b64decode(data.split(",", 1)[1]))
    print(f"wrote {OUT.relative_to(ROOT)} ({SIZE}x{SIZE}); upload it with: python tools/release.py icon")


if __name__ == "__main__":
    main()
