"""Local test server for Quire's E2E test and screenshots (stdlib only).

Answers on any Host name, so Firefox can reach it as books.quire.test,
tracker.quire.test, ... through the network.dns.localDomains pref. Every
request is logged with its host, path and Cookie header, so a test can prove
that a book never made Firefox fetch anything.

Routes:
  /fixtures/<name>      a file from tests/fixtures (application/epub+zip)
  /gutenberg/<name>     a file from tests/fixtures/gutenberg
  /dl/alice             the Gutenberg EPUB 3 with Content-Disposition: attachment; filename="alice.epub"
  /go/alice.epub        302 to /fixtures/... on the same host
  /away/book.epub       302 to the same file on other.quire.test (another site)
  /page.html            a web page with links to EPUB files (for the link menu)
  /notabook.epub        an HTML page with an .epub name
  /gone.epub            404
  /signed.epub          the EPUB 3 only with the cookie from /setcookie, else 403
  /setcookie            sets a cookie
  /hello                a plain page (the book's external link)
  anything else         404 (the tracker host's pixel, frame, refresh, ... land here and are logged)
"""
import http.server
import threading
from pathlib import Path
from urllib.parse import urlparse

FIX = Path(__file__).resolve().parent / "fixtures"
GUT = FIX / "gutenberg"
DEMO = Path(__file__).resolve().parent / "demo"


class State:
    def __init__(self):
        self.lock = threading.Lock()
        self.log = []

    def add(self, row):
        with self.lock:
            self.log.append(row)

    def requests(self, host=None, path=None):
        with self.lock:
            rows = list(self.log)
        return [r for r in rows if (host is None or r["host"] == host) and (path is None or r["path"].startswith(path))]

    def clear(self):
        with self.lock:
            self.log.clear()


STATE = State()

PAGE = """<!doctype html><html><head><meta charset="utf-8"><title>Free books</title></head>
<body style="font: 16px system-ui; padding: 30px">
<h1>Free books</h1>
<p><a id="epub3" href="/fixtures/quire-epub3.epub">The Lantern Keeper's Almanac (EPUB)</a></p>
<p><a id="alice" href="/go/alice.epub">Alice's Adventures in Wonderland (EPUB)</a></p>
<p><a id="plain" href="/hello">Not a book</a></p>
</body></html>"""


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def send(self, code, body=b"", ctype="text/plain; charset=utf-8", headers=None):
        if isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def file(self, path, headers=None):
        if not path.is_file():
            return self.send(404, "not found")
        ctype = "application/epub+zip" if path.suffix == ".epub" else "image/png" if path.suffix == ".png" else "text/html; charset=utf-8"
        return self.send(200, path.read_bytes(), ctype, headers)

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        u = urlparse(self.path)
        host = (self.headers.get("Host") or "").split(":")[0]
        STATE.add({"host": host, "path": u.path, "cookie": self.headers.get("Cookie"), "method": self.command})
        p = u.path
        if p.startswith("/fixtures/"):
            return self.file(FIX / Path(p).name)
        if p.startswith("/gutenberg/"):
            return self.file(GUT / Path(p).name)
        if p.startswith("/demo/"):
            return self.file(DEMO / Path(p).name)
        if p == "/dl/alice":
            return self.file(GUT / "pg11.epub3.images.epub", {"Content-Disposition": 'attachment; filename="alice.epub"'})
        if p == "/go/alice.epub":
            return self.send(302, "", headers={"Location": "/gutenberg/pg11.epub3.images.epub"})
        if p == "/away/book.epub":
            port = self.server.server_address[1]
            return self.send(302, "", headers={"Location": f"http://other.quire.test:{port}/fixtures/quire-epub3.epub"})
        if p == "/page.html":
            return self.send(200, PAGE, "text/html; charset=utf-8")
        if p == "/notabook.epub":
            return self.send(200, "<!doctype html><title>Sign in</title><p>Please sign in", "text/html; charset=utf-8")
        if p == "/signed.epub":
            if "quire=1" in (self.headers.get("Cookie") or ""):
                return self.file(FIX / "quire-epub3.epub")
            return self.send(403, "sign in first")
        if p == "/setcookie":
            return self.send(200, "<!doctype html><title>ok</title>ok", "text/html; charset=utf-8", {"Set-Cookie": "quire=1; Path=/; SameSite=Lax"})
        if p == "/hello":
            return self.send(200, "<!doctype html><title>Hello</title><p>Hello from outside the book.", "text/html; charset=utf-8")
        return self.send(404, "not found")


def start(port):
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


if __name__ == "__main__":
    import sys
    import time
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8975
    start(port)
    print(f"serving on 127.0.0.1:{port}")
    while True:
        time.sleep(3600)
