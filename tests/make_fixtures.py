"""Make the small EPUB files the tests read (stdlib only).

  python tests/make_fixtures.py

Writes tests/fixtures/*.epub. Every word and picture in them is made here.
The real-world books are in tests/fixtures/gutenberg/ (Project Gutenberg #11,
public domain in the USA, downloaded as they are).

  quire-epub3.epub   EPUB 3: nav document with nested lists, a cover image,
                     style sheets with @import and url(), a picture, an SVG
                     with <image>, a stored (not deflated) file whose name has
                     a space and a non-ASCII letter, a note that is not in the
                     reading order's linear flow, an obfuscated font, and
                     things that must never run or load (script, event
                     handlers, javascript: links, remote images, meta refresh,
                     iframe, object).
  quire-epub2.epub   EPUB 2: NCX table of contents, cover from <meta name="cover">,
                     XHTML 1.1 entities, a file in ISO-8859-1, a broken file that
                     only parses as HTML.
  quire-fixed.epub   EPUB 3 fixed layout, two pages of 600x800 and a picture as the third.
  quire-rtl.epub     page-progression-direction="rtl".
  quire-drm.epub     a chapter listed as AES-encrypted in encryption.xml.
  not-an-epub.epub   plain text with an .epub name.
  no-package.epub    a zip without a container or package file.
  second-book.epub   a short EPUB 3, for opening several files at once.
"""
import hashlib
import struct
import zipfile
import zlib
from pathlib import Path

OUT = Path(__file__).resolve().parent / "fixtures"
TRACKER = "http://tracker.quire.test:8975"
OUTSIDE = "http://outside.quire.test:8975/hello"

# Counted by the tests: how often each search word is in each book.
LIGHTHOUSE_CH1 = 7
LIGHTHOUSE_CH2 = 3


def png(w, h, rgb):
    """A plain PNG of one color, made by hand (no Pillow needed)."""
    raw = b"".join(b"\x00" + bytes(rgb) * w for _ in range(h))

    def chunk(kind, data):
        c = kind + data
        return struct.pack(">I", len(data)) + c + struct.pack(">I", zlib.crc32(c) & 0xFFFFFFFF)

    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


def write_epub(path, files, stored=()):
    """files: list of (name, bytes or str). mimetype goes first and is stored, as EPUB requires."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(path, "w") as z:
        z.writestr(zipfile.ZipInfo("mimetype"), b"application/epub+zip", compress_type=zipfile.ZIP_STORED)
        for name, data in files:
            if isinstance(data, str):
                data = data.encode("utf-8")
            info = zipfile.ZipInfo(name, date_time=(2026, 12, 21, 12, 0, 0))
            info.compress_type = zipfile.ZIP_STORED if name in stored else zipfile.ZIP_DEFLATED
            z.writestr(info, data)


CONTAINER = """<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="{opf}" media-type="application/oebps-package+xml"/></rootfiles>
</container>"""


def xhtml(title, body, css=(), lang="en", head_extra=""):
    links = "".join(f'<link rel="stylesheet" type="text/css" href="{c}"/>' for c in css)
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="{lang}" xml:lang="{lang}">
<head><meta charset="UTF-8"/><title>{title}</title>{links}{head_extra}</head>
<body>
{body}
</body>
</html>"""


WORDS = ("The keeper climbed the stairs each evening and wound the great clock that turned the lamp. "
         "Ships far out on the grey water counted the flashes and knew the rocks were near. "
         "In winter the wind pressed against the glass and the whole tower hummed like a bell. ")


def paras(n, start=1, word=None, every=0):
    out = []
    for i in range(start, start + n):
        extra = f" The {word} stood firm." if word and every and i % every == 0 else ""
        out.append(f'<p id="p{i}">Paragraph {i}. {WORDS}{extra}</p>')
    return "\n".join(out)


def obfuscate_idpf(data, identifier):
    key = hashlib.sha1("".join(identifier.split()).encode()).digest()
    out = bytearray(data)
    for i in range(min(1040, len(out))):
        out[i] ^= key[i % len(key)]
    return bytes(out)


FONT_BYTES = bytes((i * 7 + 3) % 256 for i in range(3000))  # not a real font: the tests compare bytes


def epub3():
    uid = "urn:uuid:5b0e1a52-8f7c-4d1e-9a3b-0c6f2d7e9a11"
    ch1 = xhtml("Chapter One", f"""
<section epub:type="chapter">
<h1 class="title">Chapter One: The Lighthouse</h1>
<p class="paper">The lighthouse stood on the last rock of the bay.</p>
<script>document.title = "SCRIPT RAN"; try {{ parent.document.body.dataset.pwned = "1"; }} catch (e) {{}}</script>
<img src="{TRACKER}/pixel.png" alt="remote"/>
<img src="../images/map.png" alt="Map of the bay" onerror="document.title='ONERROR RAN'" onload="document.title='ONLOAD RAN'" id="map1"/>
<p><a id="evil" href="javascript:document.title='LINK RAN'">A link that must do nothing</a></p>
<p><a id="toSection" href="ch2.xhtml#section-2b">Go to the harbour section</a> or read <a id="outside" href="{OUTSIDE}">the keeper's website</a>.</p>
<p>A note<a id="noteref" epub:type="noteref" href="notes.xhtml#n1">1</a> sits at the end.</p>
<iframe src="{TRACKER}/frame"></iframe>
<object data="{TRACKER}/object"></object>
<p style="background-image: url('{TRACKER}/style.png')">Inline style with a remote picture.</p>
<p class="remote-bg">A class with a remote background.</p>
{paras(60, 1, "lighthouse", 10)}
<p id="ch1-end">The last words of chapter one.</p>
</section>""", css=("../styles/book.css",), head_extra=f'<meta http-equiv="refresh" content="0;url={TRACKER}/refresh"/><script src="{TRACKER}/script.js"></script>')
    ch2 = xhtml("Chapter Two", f"""
<section epub:type="chapter">
<h1>Chapter Two: The Harbour</h1>
{paras(40, 100)}
<h2 id="section-2b">The harbour wall</h2>
<p id="after-2b">Behind the wall the boats waited for the lighthouse to wake.</p>
<figure><img src="../images/map.png" alt="Map again" id="map2"/><figcaption>The map once more.</figcaption></figure>
{paras(20, 200, "lighthouse", 10)}
</section>""", css=("../styles/book.css",))
    ch3 = xhtml("Kapitel drei", f"""
<section epub:type="chapter">
<h1>Kapitel drei: Über die Brücke</h1>
<p id="umlaut">Der Weg führt über die alte Brücke zum Leuchtturm.</p>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="200" height="120" viewBox="0 0 200 120" id="svgpic">
  <image xlink:href="../images/map.png" x="0" y="0" width="200" height="120"/>
</svg>
{paras(8, 300)}
</section>""", css=("../styles/book.css",), lang="de")
    notes = xhtml("Notes", """
<aside epub:type="footnote" id="n1"><p>1. The note says the lamp was lit in 1859.</p></aside>
""")
    cover = xhtml("Cover", '<div class="cover"><img src="../images/cover.png" alt="Cover"/></div>')
    nav = xhtml("Contents", """
<nav epub:type="toc" id="toc"><h1>Contents</h1>
<ol>
  <li><a href="cover.xhtml">Cover</a></li>
  <li><span>Part One</span>
    <ol>
      <li><a href="ch1.xhtml">Chapter One: The Lighthouse</a></li>
      <li><a href="ch2.xhtml">Chapter Two: The Harbour</a>
        <ol><li><a href="ch2.xhtml#section-2b">The harbour wall</a></li></ol>
      </li>
    </ol>
  </li>
  <li><span>Part Two</span>
    <ol><li><a href="Kapitel%20%C3%BC%203.xhtml">Kapitel drei: &#220;ber die Br&#252;cke</a></li></ol>
  </li>
  <li><a href="notes.xhtml">Notes</a></li>
</ol>
</nav>
<nav epub:type="landmarks"><ol><li><a epub:type="bodymatter" href="ch1.xhtml">Start</a></li></ol></nav>
""")
    opf = f"""<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid" xml:lang="en">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">{uid}</dc:identifier>
    <dc:title id="t2">A Subtitle That Is Not The Title</dc:title>
    <dc:title id="t1">The Lantern Keeper&#8217;s Almanac</dc:title>
    <meta refines="#t1" property="title-type">main</meta>
    <meta refines="#t2" property="title-type">subtitle</meta>
    <dc:creator>Ada Quill</dc:creator>
    <dc:creator>Ben Marsh</dc:creator>
    <dc:language>en</dc:language>
    <dc:publisher>Quire Test Press</dc:publisher>
    <meta property="dcterms:modified">2026-12-21T12:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="text/nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="cover" href="text/cover.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch1" href="text/ch1.xhtml" media-type="application/xhtml+xml" properties="remote-resources scripted"/>
    <item id="ch2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch3" href="text/Kapitel%20%C3%BC%203.xhtml" media-type="application/xhtml+xml" properties="svg"/>
    <item id="notes" href="text/notes.xhtml" media-type="application/xhtml+xml"/>
    <item id="css" href="styles/book.css" media-type="text/css"/>
    <item id="css2" href="styles/base.css" media-type="text/css"/>
    <item id="coverimg" href="images/cover.png" media-type="image/png" properties="cover-image"/>
    <item id="map" href="images/map.png" media-type="image/png"/>
    <item id="paper" href="images/paper.png" media-type="image/png"/>
    <item id="font" href="fonts/secret.otf" media-type="font/otf"/>
    <item id="missing" href="text/missing.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="cover"/>
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
    <itemref idref="missing"/>
    <itemref idref="ch3"/>
    <itemref idref="notes" linear="no"/>
  </spine>
</package>"""
    book_css = f"""@import url("base.css");
.paper {{ background: url(../images/paper.png) repeat; }}
.remote-bg {{ background-image: url("{TRACKER}/class.png"); }}
@font-face {{ font-family: "Secret"; src: url(../fonts/secret.otf); }}
"""
    base_css = "h1 { color: rgb(0, 0, 170); }\n.cover img { width: 100%; }\n"
    enc = f"""<?xml version="1.0" encoding="UTF-8"?>
<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">
  <enc:EncryptedData>
    <enc:EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/>
    <enc:CipherData><enc:CipherReference URI="OEBPS/fonts/secret.otf"/></enc:CipherData>
  </enc:EncryptedData>
</encryption>"""
    files = [
        ("META-INF/container.xml", CONTAINER.format(opf="OEBPS/package.opf")),
        ("META-INF/encryption.xml", enc),
        ("OEBPS/package.opf", opf),
        ("OEBPS/text/nav.xhtml", nav),
        ("OEBPS/text/cover.xhtml", cover),
        ("OEBPS/text/ch1.xhtml", ch1),
        ("OEBPS/text/ch2.xhtml", ch2),
        ("OEBPS/text/Kapitel ü 3.xhtml", ch3),
        ("OEBPS/text/notes.xhtml", notes),
        ("OEBPS/styles/book.css", book_css),
        ("OEBPS/styles/base.css", base_css),
        ("OEBPS/images/cover.png", png(60, 90, (40, 90, 160))),
        ("OEBPS/images/map.png", png(40, 24, (200, 120, 40))),
        ("OEBPS/images/paper.png", png(4, 4, (250, 240, 200))),
        ("OEBPS/fonts/secret.otf", obfuscate_idpf(FONT_BYTES, uid)),
    ]
    write_epub(OUT / "quire-epub3.epub", files, stored={"OEBPS/text/Kapitel ü 3.xhtml", "OEBPS/images/map.png"})


XHTML11 = """<?xml version="1.0" encoding="{enc}"?>
<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="fr">
<head><title>{title}</title><link rel="stylesheet" href="style.css" type="text/css"/></head>
<body>
{body}
</body>
</html>"""


def epub2():
    ch1 = XHTML11.format(enc="UTF-8", title="Premier", body="""<h1 id="c1">Premier chapitre</h1>
<p id="ent">Caf&eacute;&nbsp;cr&egrave;me &amp; &laquo;&#160;tartine&#160;&raquo;.</p>
""" + paras(12, 1))
    ch2 = XHTML11.format(enc="ISO-8859-1", title="Deuxi\xe8me", body="""<h1 id="c2">Deuxi\xe8me chapitre</h1>
<p id="latin">L'\xe9t\xe9 \xe0 la mer, d\xe9j\xe0 fini.</p>
<h2 id="c2b">Une section</h2>
<p>Texte de la section.</p>""").encode("iso-8859-1")
    broken = """<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Cass\u00e9</title></head>
<body><h1 id="c3">Chapitre cass\u00e9</h1><p id="broken">Un paragraphe sans fin<p>Encore un <b>autre<br> texte.</body></html>"""
    ncx = """<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head><meta name="dtb:uid" content="quire-epub2-test"/></head>
  <docTitle><text>Le Petit Livre</text></docTitle>
  <navMap>
    <navPoint id="n1" playOrder="1"><navLabel><text>Premier chapitre</text></navLabel><content src="ch1.html"/></navPoint>
    <navPoint id="n2" playOrder="2"><navLabel><text>Deuxi\u00e8me chapitre</text></navLabel><content src="ch2.html#c2"/>
      <navPoint id="n3" playOrder="3"><navLabel><text>Une section</text></navLabel><content src="ch2.html#c2b"/></navPoint>
    </navPoint>
    <navPoint id="n4" playOrder="4"><navLabel><text>Chapitre cass\u00e9</text></navLabel><content src="broken.html"/></navPoint>
  </navMap>
</ncx>"""
    opf = """<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
    <dc:title>Le Petit Livre</dc:title>
    <dc:creator opf:role="aut">Claire Fontaine</dc:creator>
    <dc:language>fr</dc:language>
    <dc:identifier id="bookid">quire-epub2-test</dc:identifier>
    <meta name="cover" content="cover-img"/>
  </metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="ch1" href="ch1.html" media-type="application/xhtml+xml"/>
    <item id="ch2" href="ch2.html" media-type="application/xhtml+xml"/>
    <item id="broken" href="broken.html" media-type="application/xhtml+xml"/>
    <item id="style" href="style.css" media-type="text/css"/>
    <item id="cover-img" href="img/couverture.png" media-type="image/png"/>
  </manifest>
  <spine toc="ncx">
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
    <itemref idref="broken"/>
  </spine>
  <guide><reference type="cover" title="Cover" href="img/couverture.png"/></guide>
</package>"""
    files = [
        ("META-INF/container.xml", CONTAINER.format(opf="content.opf")),
        ("content.opf", opf),
        ("toc.ncx", ncx),
        ("ch1.html", ch1),
        ("ch2.html", ch2),
        ("broken.html", broken),
        ("style.css", "h1 { font-variant: small-caps; }\n"),
        ("img/couverture.png", png(50, 75, (150, 40, 60))),
    ]
    write_epub(OUT / "quire-epub2.epub", files)


def simple_opf(title, items, spine, extra_meta="", spine_attrs="", props=""):
    man = "\n".join(f'    <item id="{i}" href="{h}" media-type="{t}"{p}/>' for i, h, t, p in items)
    sp = "\n".join(f'    <itemref idref="{i}"{a}/>' for i, a in spine)
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid"{props}>
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:{hashlib.md5(title.encode()).hexdigest()}</dc:identifier>
    <dc:title>{title}</dc:title><dc:creator>Quire Tests</dc:creator><dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-12-21T12:00:00Z</meta>{extra_meta}
  </metadata>
  <manifest>
{man}
  </manifest>
  <spine{spine_attrs}>
{sp}
  </spine>
</package>"""


def nav_for(entries):
    lis = "".join(f'<li><a href="{h}">{t}</a></li>' for h, t in entries)
    return xhtml("Contents", f'<nav epub:type="toc"><ol>{lis}</ol></nav>')


def fixed():
    def page(n, color):
        return f"""<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml"><head><meta name="viewport" content="width=600, height=800"/><title>Page {n}</title>
<style>body {{ margin: 0; width: 600px; height: 800px; background: {color}; }} .box {{ position: absolute; left: 50px; top: 50px; width: 500px; height: 700px; background: white; }}</style></head>
<body><div class="box" id="box{n}"><p>Fixed page {n}</p></div></body></html>"""
    items = [("nav", "nav.xhtml", "application/xhtml+xml", ' properties="nav"'),
             ("p1", "p1.xhtml", "application/xhtml+xml", ""), ("p2", "p2.xhtml", "application/xhtml+xml", ""),
             ("p3", "art.png", "image/png", "")]
    opf = simple_opf("Fixed Pages", items, [("p1", ""), ("p2", ""), ("p3", "")], extra_meta='\n    <meta property="rendition:layout">pre-paginated</meta>')
    write_epub(OUT / "quire-fixed.epub", [
        ("META-INF/container.xml", CONTAINER.format(opf="OEBPS/content.opf")),
        ("OEBPS/content.opf", opf),
        ("OEBPS/nav.xhtml", nav_for([("p1.xhtml", "Page one"), ("p2.xhtml", "Page two")])),
        ("OEBPS/p1.xhtml", page(1, "rgb(200, 30, 30)")),
        ("OEBPS/p2.xhtml", page(2, "rgb(30, 160, 60)")),
        ("OEBPS/art.png", png(300, 400, (90, 60, 160))),
    ])


def rtl():
    items = [("nav", "nav.xhtml", "application/xhtml+xml", ' properties="nav"'),
             ("a", "a.xhtml", "application/xhtml+xml", ""), ("b", "b.xhtml", "application/xhtml+xml", "")]
    opf = simple_opf("Right To Left", items, [("a", ""), ("b", "")], spine_attrs=' page-progression-direction="rtl"')
    body = lambda n: xhtml(f"Part {n}", f'<h1 id="h{n}">Part {n}</h1>' + paras(30, n * 100), lang="en")  # noqa: E731
    write_epub(OUT / "quire-rtl.epub", [
        ("META-INF/container.xml", CONTAINER.format(opf="content.opf")),
        ("content.opf", opf),
        ("nav.xhtml", nav_for([("a.xhtml", "Part A"), ("b.xhtml", "Part B")])),
        ("a.xhtml", body(1)),
        ("b.xhtml", body(2)),
    ])


def drm():
    items = [("c", "c.xhtml", "application/xhtml+xml", "")]
    opf = simple_opf("Locked Book", items, [("c", "")])
    enc = """<?xml version="1.0" encoding="UTF-8"?>
<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">
  <enc:EncryptedData>
    <enc:EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/>
    <enc:CipherData><enc:CipherReference URI="c.xhtml"/></enc:CipherData>
  </enc:EncryptedData>
</encryption>"""
    write_epub(OUT / "quire-drm.epub", [
        ("META-INF/container.xml", CONTAINER.format(opf="content.opf")),
        ("META-INF/encryption.xml", enc),
        ("content.opf", opf),
        ("c.xhtml", bytes(range(256)) * 4),
    ])


def second():
    items = [("nav", "nav.xhtml", "application/xhtml+xml", ' properties="nav"'), ("c", "c.xhtml", "application/xhtml+xml", "")]
    opf = simple_opf("A Second Book", items, [("c", "")])
    write_epub(OUT / "second-book.epub", [
        ("META-INF/container.xml", CONTAINER.format(opf="content.opf")),
        ("content.opf", opf),
        ("nav.xhtml", nav_for([("c.xhtml", "Only chapter")])),
        ("c.xhtml", xhtml("Only", "<h1>Only chapter</h1>" + paras(3))),
    ])


def broken_files():
    (OUT / "not-an-epub.epub").write_text("This is just text with an .epub name.\n", encoding="utf-8")
    with zipfile.ZipFile(OUT / "no-package.epub", "w") as z:
        z.writestr("readme.txt", "no container, no package")


if __name__ == "__main__":
    epub3()
    epub2()
    fixed()
    rtl()
    drm()
    second()
    broken_files()
    for p in sorted(OUT.glob("*.epub")):
        print(f"{p.name:22} {p.stat().st_size:7} bytes")
