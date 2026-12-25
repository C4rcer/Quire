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
  quire-arabic.epub  text that runs right to left (dir="rtl").
  quire-odd.epub     one oddity a chapter: unclosed XHTML, damaged data, an SVG
                     page, print styles, objects, a wrong UTF-16 label, a file
                     listed twice, a rights.xml without DRM.
  quire-boxes.epub   one kind of box a chapter that Firefox never breaks across
                     pages, or that is wider than one: long and wide tables,
                     boxes that crop or scroll, vertical text, lines placed by
                     position, a folded part, pictures.
  quire-backslash.epub, quire-password.epub
                     a ZIP with backslashes in its names, one with a password.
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


def arabic():
    """Text that itself runs right to left (dir="rtl"), with no page-progression-direction to say so."""
    items = [("nav", "nav.xhtml", "application/xhtml+xml", ' properties="nav"'),
             ("a", "a.xhtml", "application/xhtml+xml", ""), ("b", "b.xhtml", "application/xhtml+xml", "")]
    opf = simple_opf("Arabic Text", items, [("a", ""), ("b", "")]).replace("<dc:language>en<", "<dc:language>ar<")
    line = " ".join(["".join(chr(c) for c in w) for w in
                     ((0x643, 0x62A, 0x627, 0x628), (0x627, 0x644, 0x628, 0x62D, 0x631), (0x648, 0x627, 0x644, 0x645, 0x646, 0x627, 0x631, 0x629))] * 9)
    body = lambda n: xhtml(f"Part {n}", "\n".join(f'<p id="p{n}{i:02}">{i}. {line}</p>' for i in range(40)), lang="ar").replace('xml:lang="ar"', 'xml:lang="ar" dir="rtl"')  # noqa: E731
    write_epub(OUT / "quire-arabic.epub", [
        ("META-INF/container.xml", CONTAINER.format(opf="content.opf")),
        ("content.opf", opf),
        ("nav.xhtml", nav_for([("a.xhtml", "Part A"), ("b.xhtml", "Part B")])),
        ("a.xhtml", body(1)),
        ("b.xhtml", body(2)),
    ])


ODD_SVG = """<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="300" height="400">
<image id="inner" xlink:href="img/pic%20(1).png" width="300" height="300"/><text x="20" y="350">Drawn semaphore</text>
<a xlink:href="style.xhtml"><rect id="tap" x="100" y="100" width="100" height="100" fill="#cc4422"/></a></svg>"""


def odd():
    """Books as careless tools make them: every chapter has one thing wrong with it, or one thing seldom seen."""
    names = ["unclosed", "damaged", "drawing", "style", "label", "last"]
    items = [("nav", "nav.xhtml", "application/xhtml+xml", ' properties="nav"')]
    items += [(n, n + (".svg" if n == "drawing" else ".xhtml"), "image/svg+xml" if n == "drawing" else "application/xhtml+xml", "") for n in names]
    items += [("pic", "img/pic%20(1).png", "image/png", ""), ("css", "main.css", "text/css", "")]
    opf = simple_opf("Odd Pages", items, [(n, "") for n in names] + [("unclosed", "")])
    unclosed = """<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title/></head>
<body><a id="start"/><p id="u1">Salt & pepper on the first page.</p><div id="gap"/><p id="u2">The second paragraph.</p></body></html>"""
    q, soft, acute = chr(0x2019), chr(0xAD), chr(0x301)
    style = xhtml("Style", f"""<p id="quote">Once she said it wasn{q}t the hy{soft}phen{soft}ation of a cafe{acute} sign.</p>
<div id="bracket">.</div><div id="imported">.</div><p id="printed">Not for paper only.</p>
<object id="obj" data="img/pic%20(1).png" type="image/png">A red square</object>
<object data="movie.swf" type="application/x-shockwave-flash"><p id="fallback">Words in place of a film.</p></object>
<noscript><p id="noscript">Words for readers without scripts.</p></noscript>
<p><a id="forged" data-quire-ext="https://outside.quire.test:8975/forged">A link without an address</a></p>""", css=("main.css",),
                  head_extra='<link rel="stylesheet" media="print" href="print.css"/><style media="amzn-kf8">#printed { display: none }</style>')
    label = xhtml("Label", '<p id="label">Saved in UTF-8, labelled otherwise.</p>').replace('encoding="UTF-8"', 'encoding="utf-16"')
    nav = xhtml("Contents", '<nav epub:type="toc"><ol><li><p><a href="unclosed.xhtml">Unclosed</a></p></li><li><a href="style.xhtml">Style</a></li></ol></nav>')
    path = OUT / "quire-odd.epub"
    write_epub(path, [
        ("META-INF/container.xml", CONTAINER.format(opf="content.opf")),
        ("META-INF/rights.xml", "<rights>Sold without DRM.</rights>"),
        ("content.opf", opf),
        ("nav.xhtml", nav),
        ("unclosed.xhtml", unclosed),
        ("damaged.xhtml", xhtml("Damaged", paras(20))),
        ("drawing.svg", ODD_SVG),
        ("style.xhtml", style),
        ("label.xhtml", label),
        ("last.xhtml", xhtml("Last", '<p id="last">The last page.</p>')),
        ("main.css", '@import url("more.css") screen;\n#bracket { background-image: url("img/pic (1).png"); }\n'),
        ("more.css", '#imported { background-image: url(\'img/pic (1).png\'); }\n'),
        ("print.css", "#printed { display: none; }\n"),
        ("img/pic (1).png", png(60, 60, (200, 40, 40))),
    ])
    # Spoil the packed bytes of one chapter.
    with zipfile.ZipFile(path) as z:
        info = z.getinfo("damaged.xhtml")
    data = bytearray(path.read_bytes())
    at = info.header_offset + 30 + len(info.filename)
    for i in range(at, at + info.compress_size):
        data[i] = 0xFF
    path.write_bytes(bytes(data))


BOXES_CSS = """
.tides { border-collapse: collapse; caption-side: bottom; }
.tides td, .tides th { border: 1px solid #777; padding: 3px 8px; }
.crop { overflow: hidden; }
.slab { display: inline-block; width: 100%; }
.pinned { position: absolute; width: 100%; }
.glass { height: 8em; overflow: auto; border: 1px solid #999; }
.peek { height: 80px; overflow: hidden; }
.clamp { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
.lazy { content-visibility: auto; contain-intrinsic-size: auto 50px; }
.aside { position: absolute; width: 1px; height: 1px; overflow: hidden; }
.goods td { border: 1px solid #777; padding: 4px; }
.shelf { display: flex; }
.shelf div { flex: none; width: 160px; }
.slot { overflow-x: auto; }
.slot p, #long { white-space: nowrap; }
.slot code { white-space: pre; overflow-wrap: normal; }
.readme { display: block; width: 100%; overflow: auto; border-collapse: collapse; }
.upright { writing-mode: vertical-rl; }
.line { position: absolute; margin: 0; left: 24px; }
.title { display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100vh; }
"""


def boxes():
    """What Firefox never breaks across pages, each kind longer than a page, and what is wider than one."""
    harbors = ["Aldermouth", "Brackwater", "Cold Harbor", "Dunmore Point", "Eastquay", "Farrow Sound", "Greywick"]
    rows = "\n".join(f'<tr><td id="r{i}a">{i}</td><td id="r{i}b">{harbors[i % 7]}, seen from the {("north", "east", "south", "west")[i % 4]} wall{" at the turn of the tide" * (i % 3)}</td>'
                     f'<td id="r{i}c">{i * 7 % 90 + 10} feet</td></tr>' for i in range(1, 91))
    table = f"""<h1 id="top">Tides</h1><table class="tides" style="margin: 0 auto"><caption id="under">All depths at low water</caption>
<thead><tr><th id="ha">No.</th><th id="hb">Harbor</th><th id="hc">Depth</th></tr></thead>
<tfoot><tr><td id="fa">All</td><td id="fb">Ninety harbors</td><td id="fc">deep</td></tr></tfoot>
<tbody>{rows}</tbody></table><p id="after">After the table.</p>"""
    crops = (f'<h1>Crops</h1><div class="crop"><section class="crop">{paras(16)}</section></div><div class="slab">{paras(16, 17)}</div><div class="pinned">{paras(16, 33)}</div>')
    listing = "".join(f'<span id="c{i}">step {i}: lamp.turn({i * 6}) # and wait for the flash</span>\n' for i in range(1, 121))
    glass = f"""<h1>Glass</h1><pre class="glass">{listing}</pre><div class="peek"><img src="pic.png" alt=""/></div>
<span class="aside">Only for those who listen, and long enough to need several lines</span>
<p class="clamp" id="clamp">{WORDS.strip()} {WORDS.strip()}</p><div class="lazy">{paras(12)}</div>"""
    goods = ["Administration", "Manufacturing", "Transportation", "Entertainment", "Extraordinary", "Understanding"]
    wide = ('<h1>Goods</h1><table class="goods">' + "".join("<tr>" + "".join(f'<td id="g{r}{c}">{goods[(r + c) % 6]}</td>' for c in range(6)) + "</tr>" for r in range(8))
            + f'</table><p id="long">{WORDS.strip()}</p><div class="shelf">' + "".join(f'<div id="w{i}">Shelf {i}</div>' for i in range(1, 9))
            + f'</div><div class="slot"><p id="log">{WORDS.strip()}</p></div><pre class="slot"><code id="url">https://example.com/{"a1b2c3d4" * 25}</code></pre>' + paras(2))
    readme = "<h1>Readme</h1>" + '<table class="readme">' + "".join("<tr>" + "".join(f'<td id="q{r}{"abcde"[c]}">{goods[(r + c) % 6]} {r}</td>' for c in range(5)) + "</tr>" for r in range(1, 61)) + "</table>" + paras(2)
    formula = lambda n, x="x": ('<math xmlns="http://www.w3.org/1998/Math/MathML" display="block"><mrow>'  # noqa: E731
                                + "<mo>+</mo>".join(f'<mi id="{x}{i}">{x}</mi>' for i in range(1, n + 1)) + "</mrow></math>")
    placed = "".join(f'<p class="line" id="s{i}" style="top: {i * 30}px">Line {i} of a page that was made from a PDF.</p>' for i in range(1, 71))
    folded = f'<h1>Folded</h1>{paras(2)}<details><summary id="more">Answers</summary>{paras(40, 3)}</details>'
    pictures = "<h1>Pictures</h1>" + "".join(f'<p id="k{i}">Picture {i}.</p><div><img src="pic.png?{i}" alt=""/></div>' for i in range(1, 9)) + paras(4)
    chapters = [("table", "Long table", table), ("crops", "Boxes that crop", crops), ("glass", "A box that scrolls", glass), ("wide", "Wide table", wide),
                ("readme", "Table from Markdown", readme),
                ("formula", "Long formula", f'<h1>Sums</h1>{paras(1)}{formula(26)}<div style="width: 200px">{formula(12, "y")}</div>{paras(1, 2)}'),
                ("upright", "Vertical text", f'<h1>Upright</h1><div class="upright">{paras(30)}</div>'), ("placed", "Placed lines", placed),
                ("folded", "Folded part", folded), ("pictures", "Pictures", pictures), ("title", "Title page", '<h1 id="big">The Keeper</h1><p id="by">by nobody</p>'),
                ("last", "Last chapter", '<p id="last">The last page.</p>'), ("endless", "Endless formula", f"{paras(1)}{formula(200)}{paras(1, 2)}")]
    items = [("nav", "nav.xhtml", "application/xhtml+xml", ' properties="nav"'), ("css", "boxes.css", "text/css", ""), ("pic", "pic.png", "image/png", "")]
    items += [(n, n + ".xhtml", "application/xhtml+xml", "") for n, _, _ in chapters]
    files = [("META-INF/container.xml", CONTAINER.format(opf="content.opf")), ("content.opf", simple_opf("Tall Boxes", items, [(n, "") for n, _, _ in chapters])),
             ("nav.xhtml", nav_for([(n + ".xhtml", t) for n, t, _ in chapters])), ("boxes.css", BOXES_CSS), ("pic.png", png(300, 420, (60, 110, 140)))]
    files += [(n + ".xhtml", xhtml(t, b, css=("boxes.css",)).replace("<body>", '<body class="title">' if n == "title" else "<body>")) for n, t, b in chapters]
    write_epub(OUT / "quire-boxes.epub", files)


def renamed():
    """The second book again: with backslashes in its ZIP, and marked as locked with a password."""
    files = [("META-INF/container.xml", CONTAINER.format(opf="OEBPS/content.opf")),
             ("OEBPS/content.opf", simple_opf("Backslash Book", [("c", "text/c.xhtml", "application/xhtml+xml", "")], [("c", "")])),
             ("OEBPS/text/c.xhtml", xhtml("Only", "<h1>Only chapter</h1>" + paras(3)))]
    path = OUT / "quire-backslash.epub"
    write_epub(path, files)
    data = path.read_bytes()
    for name, _ in files:
        data = data.replace(name.encode(), name.replace("/", "\\").encode())
    path.write_bytes(data)
    locked = OUT / "quire-password.epub"
    write_epub(locked, files)
    data = bytearray(locked.read_bytes())
    for sig, flags in ((b"PK\x03\x04", 6), (b"PK\x01\x02", 8)):
        i = data.find(sig)
        while i >= 0:
            data[i + flags] |= 1
            i = data.find(sig, i + 4)
    locked.write_bytes(bytes(data))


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
    arabic()
    odd()
    boxes()
    renamed()
    broken_files()
    for p in sorted(OUT.glob("*.epub")):
        print(f"{p.name:22} {p.stat().st_size:7} bytes")
