#!/usr/bin/env python3
"""Static server for the MDI site on the Raspberry Pi.

Same as `python3 -m http.server`, plus Cache-Control headers so browsers and
Cloudflare revalidate pages and scripts after every release instead of keeping
stale copies for hours.

Requests under /api/ws/ are passed to the MDI workspace server (127.0.0.1:8790),
so the workspace API lives on the same address as the site and needs no extra
Cloudflare route.

Usage: python3 mdi_site_server.py --port 8080 --bind 127.0.0.1 --directory /home/leosandal/mdi-site/public
"""
import argparse
import functools
import http.client
import os
from http.server import BaseHTTPRequestHandler, SimpleHTTPRequestHandler, ThreadingHTTPServer

WS_PREFIX = '/api/ws/'
WS_ADDR = ('127.0.0.1', 8790)
WS_MAX_BODY = 26 * 1024 * 1024  # file uploads up to 25 MB
WS_PASS_HEADERS = ('Content-Type', 'Content-Disposition', 'Content-Security-Policy', 'Cache-Control', 'Referrer-Policy')
# Browser security headers for every static response (2026-12-20):
# no framing by other sites (clickjacking), HTTPS-only for a year, no full URLs
# leaked to other sites, and no camera/microphone/location access.
SECURITY_HEADERS = (
    ('X-Frame-Options', 'SAMEORIGIN'),
    ('Content-Security-Policy', "frame-ancestors 'self'"),
    ('Strict-Transport-Security', 'max-age=31536000'),
    ('Referrer-Policy', 'strict-origin-when-cross-origin'),
    ('Permissions-Policy', 'camera=(), microphone=(), geolocation=()'),
)
REVALIDATE = ('.html', '.js', '.mjs', '.css', '.json', '.xml', '.txt', '.webmanifest')


class Handler(SimpleHTTPRequestHandler):
    def proxy_workspace(self):
        length = int(self.headers.get('Content-Length') or 0)
        if length > WS_MAX_BODY:
            return self.reply_json(413, b'{"error":"That is too much to save at once."}')
        body = self.rfile.read(length) if length else None
        headers = {k: self.headers[k] for k in ('Authorization', 'Content-Type', 'Origin') if self.headers.get(k)}
        try:
            conn = http.client.HTTPConnection(*WS_ADDR, timeout=120)
            conn.request(self.command, self.path, body=body, headers=headers)
            res = conn.getresponse()
            data = res.read()
            conn.close()
        except OSError:
            return self.reply_json(502, b'{"error":"The workspace server is restarting. Try again in a moment."}')
        passed = {k: res.getheader(k) for k in WS_PASS_HEADERS if res.getheader(k)}
        self.reply_json(res.status, data, passed)

    def reply_json(self, status, data, passed=None):
        passed = passed or {'Content-Type': 'application/json'}
        self.send_response(status)
        for key, value in passed.items():
            self.send_header(key, value)
        self.send_header('Content-Length', str(len(data)))
        if 'Cache-Control' not in passed:
            self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        for key, value in SECURITY_HEADERS:
            if key not in passed:
                self.send_header(key, value)
        BaseHTTPRequestHandler.end_headers(self)  # skip the static-file cache headers
        if self.command != 'HEAD':
            self.wfile.write(data)

    def do_GET(self):
        if self.path.startswith(WS_PREFIX):
            return self.proxy_workspace()
        return super().do_GET()

    def do_HEAD(self):
        if self.path.startswith(WS_PREFIX):
            return self.proxy_workspace()
        return super().do_HEAD()

    def do_POST(self):
        if self.path.startswith(WS_PREFIX):
            return self.proxy_workspace()
        self.send_error(405)

    do_PATCH = do_POST
    do_DELETE = do_POST

    def send_response(self, code, message=None):
        self._status = code
        super().send_response(code, message)

    def end_headers(self):
        path = self.path.split('?', 1)[0].split('#', 1)[0].lower()
        if getattr(self, '_status', 200) >= 400:
            # Never let browsers or Cloudflare keep an error (e.g. a 404 for a file added later).
            self.send_header('Cache-Control', 'no-store')
        elif path.endswith('/') or path.endswith(REVALIDATE) or '.' not in path.rsplit('/', 1)[-1]:
            # Always check with the server; a 304 keeps repeat visits fast.
            self.send_header('Cache-Control', 'no-cache')
        else:
            # Images, video, fonts: cache for a day.
            self.send_header('Cache-Control', 'public, max-age=86400')
        self.send_header('X-Content-Type-Options', 'nosniff')
        for key, value in SECURITY_HEADERS:
            self.send_header(key, value)
        super().end_headers()

    def list_directory(self, path):
        # Never show folder listings (e.g. /relay-screens/); answer as a missing page.
        self.send_error(404)
        return None

    def send_error(self, code, message=None, explain=None):
        # Show the branded 404.html for missing pages; everything else keeps the default.
        page = os.path.join(self.directory, "404.html")
        if code != 404 or not os.path.isfile(page):
            return super().send_error(code, message, explain)
        with open(page, "rb") as f:
            body = f.read()
        self.send_response(404, message)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, default=8080)
    parser.add_argument('--bind', default='127.0.0.1')
    parser.add_argument('--directory', required=True)
    args = parser.parse_args()
    handler = functools.partial(Handler, directory=args.directory)
    ThreadingHTTPServer((args.bind, args.port), handler).serve_forever()


if __name__ == '__main__':
    main()
