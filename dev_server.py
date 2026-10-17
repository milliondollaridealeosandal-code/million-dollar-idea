from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import mimetypes

ROOT = Path(__file__).parent
FILES = {
    '/': ROOT / 'index.html',
    '/styles.css': ROOT / 'styles.css',
    '/script.js': ROOT / 'script.js',
    '/founder-connect.html': ROOT / 'founder-connect.html',
    '/founder-connect.css': ROOT / 'founder-connect.css',
    '/founder-connect.js': ROOT / 'founder-connect.js',
    '/chalk-growth.jpg': ROOT / 'public' / 'chalk-growth.jpg',
    '/manus-routes.json': ROOT / 'public' / 'manus-routes.json',
}

class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        self.serve(False)
    def do_HEAD(self):
        self.serve(True)
    def serve(self, head_only):
        path = FILES.get(self.path.split('?', 1)[0])
        if not path or not path.exists():
            self.send_error(404)
            return
        data = path.read_bytes()
        self.send_response(200)
        self.send_header('Content-Type', mimetypes.guess_type(path.name)[0] or 'application/octet-stream')
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-cache')
        self.end_headers()
        if not head_only:
            self.wfile.write(data)
    def log_message(self, fmt, *args):
        print('preview:', fmt % args)

ThreadingHTTPServer(('127.0.0.1', 3000), Handler).serve_forever()
