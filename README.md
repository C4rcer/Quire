# Quire: EPUB Reader

Firefox add-on (desktop and Android) for reading EPUB books in Firefox,
offline. Open a file or drop it on Quire's page; Quire keeps the book in a
library on the device and opens it again where you left off. Free, every
feature unlocked, no ads, no tracking, optional Ko-fi tip.

Why this one: Firefox can show a PDF but not an EPUB. The add-on people use
for it, EPUBReader, has about 120k users on AMO, 3.7 stars, was last updated
in 2020-06, and asks at install for `webRequest`, `webRequestBlocking`,
`<all_urls>` and `downloads`. Quire asks for no website access at install,
needs no server, and never runs a book's scripts.

On AMO: https://addons.mozilla.org/firefox/addon/quire-epub-reader/ (in review since
2026-12-22). Source and issues: https://github.com/C4rcer/Quire.

Not part of YouTube/Twitch Enhancer: that add-on only runs on youtube.com and
twitch.tv and has nothing to do with books.

## Name

"Quire: EPUB Reader", slug `quire-epub-reader`, gecko id
`quire-epub-reader@c4rcer`, MPL-2.0. A quire is a set of folded sheets, the
unit a book is sewn from. The slug and the guid both returned 404 on AMO on
2026-12-21.

## What it does

- **Opens local EPUB files**: the Open EPUB button (a file picker, several
  files at once) or a file dropped anywhere on Quire's page. One file opens;
  several are added to the library. The toolbar button opens Quire's page in
  a tab (or goes to the one already open).
- **A library on the device**: each book, its cover (a 300 px JPEG made on
  import) and the place in it are kept in this Firefox. Sorted by last read,
  date added, title or author; how far each book has been read on its card;
  "New" on books not opened yet; Remove with two clicks.
- **Reopens every book where you left off**: the place is the first letter on
  the page (a node path and offset), so it survives a different window size,
  text size or font, and a few relayouts in a row do not creep backwards.
- **Pages**: CSS columns, two side by side on a wide screen. Arrow keys,
  PageUp/PageDown, Space, the mouse wheel, a click in the outer quarters of the
  page, a swipe; Home/End for the chapter's first and last page; `[` `]` for
  chapters. Or one scrolling page per chapter.
- **All of the text, whatever box it is in**: tables, code and framed parts
  longer than a page continue on the next one, and what is wider than the page is
  made to fit. See [Boxes that don't fit](#boxes-that-dont-fit).
- **Table of contents** from the EPUB 3 nav or the EPUB 2 NCX, with the
  chapter you are in marked, plus the book's details.
- **Search** across the whole book, accents and case ignored, across tag
  boundaries. Straight and curly quotes, and hyphens and dashes, count as the
  same; soft hyphens are ignored. Results grouped by chapter with the words around them; matches
  marked on the page with the CSS Custom Highlight API (the book's DOM is not
  changed).
- **Display**: light, sepia and dark themes, the book's
  font or a serif or sans one, text size 70 to 200%, line spacing, margins,
  alignment, the book's own styles on or off, two pages or one. The settings
  apply to every book.
- **Links**: links inside the book go to the place they point at, and Back
  (Backspace, or the button that appears) returns. Web links open in a new tab.
- **Open from the web**: "Open EPUB in Quire" on links to `.epub` files (a
  computer's context menu), or an address pasted on Quire's page. Firefox asks
  for that one site at that moment. See [Downloading from a site](#downloading-from-a-site).
- **Fixed-layout books** (picture books, comics) are shown a page at a time,
  scaled to fit, at the size the book gives in its viewport. **Right-to-left
  books** turn the other way, arrow keys and clicks included.
- **What it refuses, and says so**: DRM-protected books (`rights.xml`,
  `sinf.xml`, or encryption that is not font obfuscation), files that are not
  EPUB, damaged files, books with nothing to read.

## The book frame

A chapter is shown in `<iframe sandbox="allow-same-origin" srcdoc>` whose own
CSP is `default-src 'none'; img-src blob: data:; media-src blob:; font-src
blob: data:; style-src 'unsafe-inline' blob:`. No `allow-scripts`, so nothing
in a book runs; no network source, so nothing loads from the internet.
`allow-same-origin` only lets Quire's page lay out and read the frame.

Before a chapter goes in, `lib/chapter.js` cleans it:

- Drops `script`, `iframe`, `frame`, `object`, `embed`, `applet`, `base`,
  `meta`, `portal`, `noscript`, `template`, `dialog` and links that are not
  style sheets; strips `on*` attributes, `javascript:` and `vbscript:` URLs,
  `srcset`, `ping`, `autoplay`, `autofocus` and `target`.
- Rewrites every picture, font and style sheet of the book to a `blob:` URL
  (`img`, SVG `image href`/`xlink:href`, CSS `url()` and `@import` inlined,
  `style` attributes). A remote URL stays remote and is blocked by the CSP.
- Marks links: `data-quire-href` for a place in the book, `data-quire-ext` for
  `http`, `https` and `mailto`. Quire handles clicks itself.

The E2E checks that a book with a script, a remote picture, a remote style
picture, an iframe, an object and a meta refresh sends no request at all.

## Boxes that don't fit

Quire's pages are CSS columns, and there are boxes that Firefox never breaks across
columns: tables, boxes that crop or scroll what is in them, inline blocks, boxes placed
by position. (Seen on Firefox 147. Ordinary blocks, lists, floats, and most flex boxes
and grids do break.) When one was taller than a page, 0.1.1 showed its first page and
left the rest out, and nothing on the screen said so. Since 0.1.2, `lib/fit.js` looks at
every box after each layout:

- **Taller than the page**: boxes that crop or scroll are opened, inline blocks become
  blocks, boxes placed by position go back into the text, and a `<body>` that is itself a
  flex box or a grid becomes a plain one. A table becomes rows of blocks that keep the
  widths, lines and alignment of its cells; its footer, and a caption meant to go below
  it, still come last.
- **Wider than the page**: a table's columns keep their shares while its text shrinks, to
  no less than 60%; words that still don't fit are broken. Formulas shrink to no less
  than half. Long lines wrap, boxes that cut them off are opened, and rows and grids go
  one below the other.
- **Vertical text** longer than a page is set in rows.
- **What still doesn't fit** (a page made of lines placed by position, a very long
  formula) makes that one chapter scroll, sideways too if it has to. The keys, swipes and
  clicks work as before, and the next chapter has pages again.

What is cropped or hidden on purpose stays so: the edge of a picture, a heading hidden
behind a logo, words for screen readers. The changes go into the `style` attributes of
the chapter's own elements and are taken back before the next layout. No element is added
or moved, so saved places and search results still fit.

A picture that arrives late, or a part of the chapter that the reader unfolds, is counted
too.

## Reading the file

No library is vendored. `lib/zip.js` reads the ZIP's central directory
(ZIP64 too) and inflates entries with `DecompressionStream("deflate-raw")`,
capped at 256 MB per entry against zip bombs. Names are UTF-8 with a
windows-1252 fallback, looked up case-insensitively when the exact name is
missing.

`lib/epub.js` follows `container.xml` to the package (or any `.opf`), then
reads the metadata (the main title, creators, language, publisher,
`rendition:layout`), the manifest with its fallback chains, the spine with
`page-progression-direction`, the cover (cover-image property, `meta
name="cover"`, the guide, or a file name) and the table of contents. Text is
decoded by BOM, then the XML declaration or meta charset, then UTF-8.
Obfuscated fonts are restored: IDPF (SHA-1 of the identifier, first 1040
bytes) and Adobe (the UUID, first 1024 bytes).

## Storage

| Where | Key | Holds |
| --- | --- | --- |
| IndexedDB `quire`, store `files` | book id | `{ id, blob, cover }`: the EPUB file and its cover |
| `storage.local` | `book:<id>` | title, author, added, opened, the place `{ spine, path, offset, frac }`, progress |
| `storage.local` | `settings`, `sortBy` | display settings, library order |
| `storage.local` | `pagesTurned`, `supportNudge` | the count for the one-time thank-you card |

A book's id is the first 16 bytes of its file's SHA-256, so the same file
opened twice is one book. If Firefox drops the IndexedDB copy, the card says
"Open file again" and the place is kept.

## Downloading from a site

An extension page can only fetch from a site it has host access to (Firefox
answers others with a CORS network error), so Quire has
`optional_host_permissions: ["*://*/*"]` and asks for `*://<host>/*`:

- In the link menu, `permissions.request` is called straight from the click,
  so Firefox shows its prompt for that host. A yes opens Quire next to the page
  with `#url=<address>`; Quire downloads with the site's cookies
  (`credentials: "include"`, so a book behind a sign-in works), refuses an
  HTML answer, takes the name from Content-Disposition and opens the book.
- From the field on Quire's page, the request comes from the button's click.
- A link that forwards to another site without access fails with a hint to
  download the file and open it.
- The sites Quire may download from are listed on its page, each with a
  button that gives the access back (`permissions.remove`).

## Privacy and permissions

- `storage`, `unlimitedStorage` and `menus` at install, nothing else, and none
  of them shows a warning. Without `unlimitedStorage` the library is
  best-effort storage, which Firefox may clear when the disk runs low. No
  `tabs`, no host access, no content scripts: Quire never reads or changes web pages.
- Optional: one host at a time, as above, only when the user opens a book from
  that site.
- `data_collection_permissions: none`, no remote code, no analytics. The only
  network requests are the downloads the user asks for.
- The manifest's CSP for Quire's own pages leaves out
  `upgrade-insecure-requests` (part of MV3's default) so a book on a plain
  `http` site downloads, and allows `blob:` and `data:` pictures and fonts for
  the book frame.

## Firefox facts found on the way

- An extension page without the `tabs` permission sees `tab.url` as an empty
  string for sites it has no host access to, but `tabs.query({ url })` with
  its own `moz-extension://` address works, which is how the toolbar button
  finds Quire's open tab.
- `fetch(..., { credentials: "include" })` from an extension page sends the
  site's cookies once the host is granted.
- With CSS columns, the scroll width of the document leaves out the padding
  after the last column, so `scrollLeft = page * width` falls short by the
  margin on a chapter's last page (it showed on Android first). A hidden 1 px
  marker outside the body, placed at `pages * width - 1`, makes the scroll
  width whole pages.
- In right-to-left text the columns run to the left and `scrollLeft` counts
  down from 0. The page layout forces `direction` on both `html` and `body`,
  so the two always agree.
- In a private window an extension page can't write to IndexedDB
  (`InvalidStateError`), so Quire says that it can't keep books there.
- The second of two quick clicks (or taps) is a double click to Firefox: it
  selects the word under it, and the new page may have a link right there. So
  quick clicks at the page's edge repeat the page turn (`clickTurn` in
  `lib/reader.js`), and a double click elsewhere still selects a word.
- `load` fires on a `<style>` element each time its text is set, and a listener on
  the document that captures sees it. Quire sets its own at every layout, so the
  listener for late pictures leaves style sheets out.
- The document's scroll position outlives the chapter: put a new `<body>` in and it
  is still scrolled down, so everything is measured from the top first.
- A part with `content-visibility: auto` isn't laid out until it comes near the
  screen: a chapter made of such parts counted 2 pages instead of 15. The book
  frame switches it off.
- In the scroll layout Firefox wraps the text anew as soon as the window changes,
  before any script can look up the place in the old layout. So the text has a fixed
  width there too, until Quire has looked.
- Firefox for Android scrolls back to a text field that has the focus when a
  prompt closes, away from a message shown further up. On a phone the address
  field gives up the focus when its form is sent.

## Android

Listed for Firefox for Android too (`gecko_android`, 142.0). Tested by hand on
the Android emulator (Android 16, x86_64) with Firefox for Android 162, with a
debug copy under its own gecko id (`quire-debug@test.local`), driven over adb.

Checked on 2026-12-23 with 0.1.1 (0.1.2 changes how a chapter is laid out; that was
tested on a computer in windows as small as a phone, not on the emulator):

- Quire opens from Firefox's menu under Extensions. The books and the places in
  them kept by 0.1.0 are still there.
- Open EPUB brings up Android's file picker, for one file or several at once;
  a file that is no book and one with DRM are refused with the reason.
- Swipes, taps on the page's edges (quick ones too), the arrow buttons and the
  slider turn pages, also across chapters and in right-to-left books. A long
  press or a double tap in the middle selects a word. Pinching zooms and turns
  no page.
- Contents, search, themes, fonts, text size, Scroll, landscape and Android's
  dark mode, with the place kept; links in a book and the way back; Android's
  Back button; fixed pages; a damaged chapter; a 3 MB book.
- A book from a web address: Firefox asks for that one site, both answers work,
  and the site can be taken off the list again.
- Remove, sorting, and the add-on list, which shows only the add-ons that exist
  for Android.

The right-click menu is a computer thing; on a phone, paste the address on
Quire's page.

## Languages

Quire's own interface is in English. Its AMO listing is written in ten
languages: English in `store-assets/listing.json`, and German, Spanish, French,
Italian, Japanese, Polish, Brazilian Portuguese, Russian and Simplified Chinese
in `store-assets/translations/`. Each says that the interface is in English.
`python tools/release.py listing --dry-run` checks them all; without
`--dry-run` it sends them in one write.

## More free add-ons

Quire's page ends with a short list of my other free add-ons. The list is part
of the add-on (`src/shared/more-addons.js`); nothing is fetched to show it.

- [Tempo](https://addons.mozilla.org/firefox/addon/tempo-video-speed-controller/): speed up or slow down any video, with shortcuts and per-site memory
- [Forte](https://addons.mozilla.org/firefox/addon/forte-volume-booster-equalizer/): make any site louder, up to 600%, with a 10-band equalizer
- [YouTube/Twitch Enhancer](https://addons.mozilla.org/firefox/addon/youtube-twitch-enhancer/): block channels, remove Shorts, chat overlay and more for YouTube and Twitch
- [Prune](https://addons.mozilla.org/firefox/addon/prune-bookmark-cleaner/): find dead links and duplicate bookmarks, and clean up with undo (computer only)
- [Pipette](https://addons.mozilla.org/firefox/addon/pipette-color-picker/): pick any color on a page and copy it as HEX, RGB or HSL (computer only)
- [Excerpt](https://addons.mozilla.org/firefox/addon/excerpt-markdown-web-clipper/): clip an article or a selection to clean Markdown
- [Heron](https://addons.mozilla.org/firefox/addon/heron-website-change-monitor/): get told when a web page, or one part of it, changes
- [Dustpan](https://addons.mozilla.org/firefox/addon/dustpan-cookie-cleaner/): delete a site's cookies after you close its last tab, except the sites you keep
- [TalentLedger](https://addons.mozilla.org/firefox/addon/talent-ledger/): track candidates, notes and follow-ups for recruiting, privately, beside LinkedIn (computer only)

## Layout

```
src/                      everything that ships
  manifest.json
  background.js           toolbar button, "Open EPUB in Quire" link menu, its permission request
  app/                    Quire's page (also the options page): library, reader, panels, support
  lib/zip.js              ZIP reader on DecompressionStream
  lib/epub.js             package, spine, table of contents, cover, DRM check, font de-obfuscation
  lib/chapter.js          parsing and cleaning a chapter, blob URLs, search, node paths
  lib/reader.js           the book frame: layout, pages, places, links, highlights
  lib/fit.js              makes tables and other boxes fit the page
  lib/store.js            IndexedDB files, book records, settings
  shared/support.*        Ko-fi pill + one-time milestone card (from the template)
  shared/more-addons.*    "More free add-ons" card + rate link (same file in every add-on)
  icons/icon.svg
store-assets/listing.json AMO listing text in English, category, Ko-fi contributions_url
store-assets/translations/ the listing's name, summary and description in nine more languages
store-assets/screenshots/ 1280x800 listing images (made by tests/screenshots.py)
tests/                    real-Firefox E2E, local test server, fixtures, screenshots
tests/fixtures/           self-made EPUB 2/3 edge cases (make_fixtures.py) + Project Gutenberg's Alice
tools/release.py          build / lint / submit / status / contrib / screenshots
```

## Develop and test

```powershell
python tools/release.py lint                 # build + web-ext lint the zip (expect 0/0/0)
python -m pip install selenium pillow        # once, ideally in a venv, for the tests
python tests/make_fixtures.py                # regenerate the self-made fixtures (deterministic)
python tests/e2e_firefox.py                  # all eight sessions
python tests/e2e_firefox.py books            # one session by name
python tests/screenshots.py                  # regenerate store screenshots (needs tests/demo/books)
```

The screenshots use seven more Project Gutenberg books in the git-ignored
`tests/demo/books/` (`pg1342`, `pg84`, `pg1661`, `pg2701`, `pg345`, `pg35`,
`pg1260`), fetched from `https://www.gutenberg.org/ebooks/<n>.epub3.images`.

The E2E installs the extracted built zip in throwaway headless, muted Firefox
profiles and serves books from `tests/server.py` under made-up host names
(`network.dns.localDomains`). Never run it against a real profile.

To save time, `main link`, `books private phone`, `odd turns` and `boxes` can run at
the same time in four terminals: only `main` and `link` start the test server.

Result on Firefox 147.0.3 (2026-12-25, version 0.1.2): 291 of 291. The `boxes` session
run on 0.1.1 fails 31 of its 52 checks.

| Session | Checks | What it covers |
| --- | --- | --- |
| `main` | 112 | Manifest permissions; the toolbar button opens Quire's page and goes back to the open one. Opening an EPUB 3 book with the picker: library record, cover, title. The sandbox: no script runs (inline, `on*`, `javascript:`), no remote picture, style picture, frame, object or refresh is fetched, the book's own pictures, fonts and `@import`ed styles show. Pages: two columns on a wide screen, arrow keys, Space, PageDown, real key presses, the wheel, clicks on the edges, End, the last page scrolled fully into place, chapter to chapter both ways. Links in the book and Back, web links in a new tab. Contents (nested, with the book's details) and the current chapter. Search across chapters, accents and case, matches highlighted. Every display setting, and the place kept through several changes in a row. The place saved as you read and kept after a reload, from the library and in a new tab; the position slider. Obfuscated fonts restored. Ko-fi pill, thank-you card, "More free add-ons". |
| `books` | 40 | EPUB 2 with an NCX; Project Gutenberg's Alice as EPUB 3 and EPUB 2; a fixed-layout book with an image page; a right-to-left book (keys and clicks reversed); a DRM book, a file that is not an EPUB, an EPUB without a package; several files at once; a dropped file; sorting and two-click Remove; the stored copy gone and the file opened again at the same place. |
| `odd` | 27 | Text that itself runs right to left: every paragraph shown, the last page, the place kept. A book with one fault a chapter: unclosed XHTML, damaged data, an SVG page, names with brackets, print and Kindle styles, `<object>` and `<noscript>`, a wrong UTF-16 label, a file listed twice, a rights.xml without DRM. Search through curly quotes, soft hyphens, separate accents, Korean and ligatures. Backslashes in the ZIP, a ZIP with a password. |
| `boxes` | 52 | A book of what Firefox doesn't break across pages, on a wide screen and at 480 px: a table of 90 rows with its columns, lines, footer and caption; boxes that crop, scroll or clamp, inline blocks, boxes placed by position; a table, a row and lines wider than the page; a table as Markdown tools set it; formulas; vertical text; a page of placed lines that scrolls. Every one is read to its last letter by turning pages. An unfolded part and late pictures are counted. What is cropped or hidden on purpose stays so. A search result far down a table, and the place kept from Pages to Scroll and back and at a new window size. |
| `turns` | 31 | A chapter that loads slowly: quick page turns, a new window size, going back. A book that fails to open, one book in two tabs, small touchpad steps, pinch, selection and swipe, the slider, quick clicks at the page's edge and on a cover, a double click on a word, Space and arrow keys on buttons and panels, fixed pages with Scroll chosen, two imports at once, messages that come into view, a download that breaks off, no install warning. |
| `private` | 2 | In a private window Quire says it can't keep books, and doesn't call a good book damaged. |
| `link` | 24 | No site access at the start; "Open EPUB in Quire" only on `.epub` links; Firefox's prompt for that one site, no and yes; access held for that site only; the book downloaded once with a GET and kept under its file name; no second prompt; a same-site redirect; a web page, a missing file, a redirect to a site without access; only http and https; the field on Quire's page; Content-Disposition names; a book behind a sign-in (the site's cookie sent); the list of allowed sites and giving one back. |
| `phone` | 3 | At 360 px nothing sticks out sideways in the library or the reader, and the reader shows one column; the address field gives up the focus on a phone only. |
