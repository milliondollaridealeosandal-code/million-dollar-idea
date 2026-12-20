from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import mimetypes
import json
import os

ROOT = Path(__file__).parent
FILES = {
    '/': ROOT / 'index.html',
    '/index.html': ROOT / 'index.html',
    '/styles.css': ROOT / 'styles.css',
    '/home-start.css': ROOT / 'home-start.css',
    '/social-preview.svg': ROOT / 'social-preview.svg',
    '/mdi-logo.svg': ROOT / 'mdi-logo.svg',
    '/site-theme.css': ROOT / 'site-theme.css',
    '/mdi-motion.css': ROOT / 'mdi-motion.css',
    '/mdi-motion.js': ROOT / 'mdi-motion.js',
    '/mdi-access.js': ROOT / 'mdi-access.js',
    '/local-preview.js': ROOT / 'local-preview.js',
    '/canonical-origin.js': ROOT / 'canonical-origin.js',
    '/mdi-auth-core.js': ROOT / 'mdi-auth-core.js',
    '/script.js': ROOT / 'script.js',
    '/relay-showcase.css': ROOT / 'relay-showcase.css',
    '/founder-connect.html': ROOT / 'founder-connect.html',
    '/founder-connect.css': ROOT / 'founder-connect.css',
    '/founder-connect.js': ROOT / 'founder-connect.js',
    '/funding.html': ROOT / 'funding.html',
    '/funding.css': ROOT / 'funding.css',
    '/funding.js': ROOT / 'funding.js',
    '/funding-apply.html': ROOT / 'funding-apply.html',
    '/funding-apply.css': ROOT / 'funding-apply.css',
    '/funding-apply.js': ROOT / 'funding-apply.js',
    '/admin-funding-paid.js': ROOT / 'admin-funding-paid.js',
    '/resources.html': ROOT / 'resources.html',
    '/resources.css': ROOT / 'resources.css',
    '/resources.js': ROOT / 'resources.js',
    '/events.html': ROOT / 'events.html',
    '/events.css': ROOT / 'events.css',
    '/events.js': ROOT / 'events.js',
    '/india-events.js': ROOT / 'india-events.js',
    '/admin.html': ROOT / 'admin.html',
    '/admin.css': ROOT / 'admin.css',
    '/admin.js': ROOT / 'admin.js',
    '/admin-events.html': ROOT / 'admin-events.html',
    '/admin-events.css': ROOT / 'admin-events.css',
    '/admin-events.js': ROOT / 'admin-events.js',
    '/admin-startups.html': ROOT / 'admin-startups.html',
    '/admin-startups.css': ROOT / 'admin-startups.css',
    '/admin-startups.js': ROOT / 'admin-startups.js',
    '/admin-audit.html': ROOT / 'admin-audit.html',
    '/admin-audit.js': ROOT / 'admin-audit.js',
    '/admin-funding.html': ROOT / 'admin-funding.html',
    '/admin-funding.css': ROOT / 'admin-funding.css',
    '/admin-funding.js': ROOT / 'admin-funding.js',
    '/workspace.html': ROOT / 'workspace.html',
    '/workspace.css': ROOT / 'workspace.css',
    '/workspace.js': ROOT / 'workspace.js',
    '/workspace-messages.js': ROOT / 'workspace-messages.js',
    '/ws-glass.css': ROOT / 'ws-glass.css',
    '/ws-boot.js': ROOT / 'ws-boot.js',
    '/ws-app.js': ROOT / 'ws-app.js',
    '/ws-editor.js': ROOT / 'ws-editor.js',
    '/ws-team.js': ROOT / 'ws-team.js',
    '/messages.css': ROOT / 'messages.css',
    '/dashboard.html': ROOT / 'dashboard.html',
    '/dashboard.css': ROOT / 'dashboard.css',
    '/dashboard.js': ROOT / 'dashboard.js',
    '/login.html': ROOT / 'login.html',
    '/signup.html': ROOT / 'signup.html',
    '/auth.css': ROOT / 'auth.css',
    '/auth.js': ROOT / 'auth.js',
    '/auth-bootstrap.js': ROOT / 'auth-bootstrap.js',
    '/auth-providers.css': ROOT / 'auth-providers.css',
    '/firebase-client.js': ROOT / 'firebase-client.js',
    '/firebase-config.js': ROOT / 'firebase-config.js',
    '/cloudflare-config.js': ROOT / 'cloudflare-config.js',
    '/supabase-config.js': ROOT / 'supabase-config.js',
    '/firebase-workspace.js': ROOT / 'firebase-workspace.js',
    '/workspace-bootstrap.js': ROOT / 'workspace-bootstrap.js',
    '/workspace-schema.js': ROOT / 'workspace-schema.js',
    '/onboarding.html': ROOT / 'onboarding.html',
    '/onboarding.css': ROOT / 'onboarding.css',
    '/onboarding.js': ROOT / 'onboarding.js',
    '/team.html': ROOT / 'team.html',
    '/about.html': ROOT / 'about.html',
    '/profile.html': ROOT / 'profile.html',
    '/profile.css': ROOT / 'profile.css',
    '/profile.js': ROOT / 'profile.js',
    '/founder-verification.js': ROOT / 'founder-verification.js',
    '/admin-founders.html': ROOT / 'admin-founders.html',
    '/admin-founders.js': ROOT / 'admin-founders.js',
    '/home-events.js': ROOT / 'home-events.js',
    '/home-events.css': ROOT / 'home-events.css',
    '/pre-register.html': ROOT / 'pre-register.html',
    '/pre-register.js': ROOT / 'pre-register.js',
    '/pre-register.css': ROOT / 'pre-register.css',
    '/terms.html': ROOT / 'terms.html',
    '/privacy.html': ROOT / 'privacy.html',
    '/refunds.html': ROOT / 'refunds.html',
    '/contact.html': ROOT / 'contact.html',
    '/legal.css': ROOT / 'legal.css',
    '/admin-event-dashboard.html': ROOT / 'admin-event-dashboard.html',
    '/admin-event-dashboard.js': ROOT / 'admin-event-dashboard.js',
    '/admin-event-dashboard.css': ROOT / 'admin-event-dashboard.css',
    '/admin-event-checkin.html': ROOT / 'admin-event-checkin.html',
    '/admin-event-checkin.js': ROOT / 'admin-event-checkin.js',
    '/admin-event-checkin.css': ROOT / 'admin-event-checkin.css',
    '/admin-talent.html': ROOT / 'admin-talent.html',
    '/admin-talent.js': ROOT / 'admin-talent.js',
    '/talent-intros.js': ROOT / 'talent-intros.js',
    '/my-tickets.html': ROOT / 'my-tickets.html',
    '/my-tickets.js': ROOT / 'my-tickets.js',
    '/my-tickets.css': ROOT / 'my-tickets.css',
    '/mdi-coupon.css': ROOT / 'mdi-coupon.css',
    '/relay-tour.js': ROOT / 'relay-tour.js',
    '/talent-listing.js': ROOT / 'talent-listing.js',
    '/founder-talent.js': ROOT / 'founder-talent.js',
    '/social-preview.jpg': ROOT / 'social-preview.jpg',
    '/relay-film.mp4': ROOT / 'relay-film.mp4',
    '/relay-film-poster.jpg': ROOT / 'relay-film-poster.jpg',
    '/relay-screens/01-work.svg': ROOT / 'relay-screens' / '01-work.svg',
    '/relay-screens/02-workflows.svg': ROOT / 'relay-screens' / '02-workflows.svg',
    '/relay-screens/03-skills.svg': ROOT / 'relay-screens' / '03-skills.svg',
    '/relay-screens/04-connections.svg': ROOT / 'relay-screens' / '04-connections.svg',
    '/relay-screens/05-settings-profile.svg': ROOT / 'relay-screens' / '05-settings-profile.svg',
    '/relay-screens/06-settings-agent-roles.svg': ROOT / 'relay-screens' / '06-settings-agent-roles.svg',
    '/relay-screens/07-settings-data-privacy.svg': ROOT / 'relay-screens' / '07-settings-data-privacy.svg',
    '/profile-bootstrap.js': ROOT / 'profile-bootstrap.js',
    '/chalk-growth.jpg': ROOT / 'public' / 'chalk-growth.jpg',
    '/manus-routes.json': ROOT / 'public' / 'manus-routes.json',
    '/MDI_India_Startup_Ecosystem_Market_Research.pdf': ROOT / 'MDI_India_Startup_Ecosystem_Market_Research.pdf',
    '/mdi-pricing-meeting-v2.pdf': ROOT / 'mdi-pricing-meeting-v2.pdf',
}

FIREBASE_ENV_KEYS = {
    'apiKey': 'FIREBASE_API_KEY',
    'authDomain': 'FIREBASE_AUTH_DOMAIN',
    'projectId': 'FIREBASE_PROJECT_ID',
    'storageBucket': 'FIREBASE_STORAGE_BUCKET',
    'messagingSenderId': 'FIREBASE_MESSAGING_SENDER_ID',
    'appId': 'FIREBASE_APP_ID',
    'measurementId': 'FIREBASE_MEASUREMENT_ID',
    'databaseURL': 'FIREBASE_DATABASE_URL',
}
def server_env_keys():
    return set(FIREBASE_ENV_KEYS.values())

def load_local_env():
    """Load simple KEY=value entries without adding a runtime dependency."""
    env_file = ROOT / '.env'
    if not env_file.exists():
        return
    for raw_line in env_file.read_text(encoding='utf-8').splitlines():
        line = raw_line.strip()
        if not line or line.startswith('#') or '=' not in line:
            continue
        key, value = line.split('=', 1)
        key, value = key.strip(), value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in {'"', "'"}:
            value = value[1:-1]
        if key in server_env_keys():
            # For this local preview, the project .env is authoritative. A
            # shell may export stale Firebase values that look valid, so only
            # accepting empty/placeholder env vars can keep serving the wrong
            # Firebase project after a restart.
            os.environ[key] = value

def firebase_config_module():
    config = {
        key: os.environ.get(env_key, f'YOUR_{key.upper()}')
        for key, env_key in FIREBASE_ENV_KEYS.items()
    }
    if config['authDomain'].startswith('YOUR_') and not config['projectId'].startswith('YOUR_'):
        config['authDomain'] = f"{config['projectId']}.firebaseapp.com"
    if config['storageBucket'].startswith('YOUR_') and not config['projectId'].startswith('YOUR_'):
        config['storageBucket'] = f"{config['projectId']}.firebasestorage.app"
    return f'export const firebaseConfig = Object.freeze({json.dumps(config)});\n'

load_local_env()
PORT = int(os.environ.get('PORT', '3000'))
ADMIN_ALIASES = {
    '/admin': '/admin.html',
    '/admin/login': '/login.html?next=admin.html&admin=1',
    '/admin/events': '/admin-events.html',
    '/admin/startups': '/admin-startups.html',
    '/admin/audit': '/admin-audit.html',
}

WS_API = ('127.0.0.1', int(os.environ.get('MDI_WS_PORT', '8790')))

class Handler(BaseHTTPRequestHandler):
    def proxy_ws(self):
        # Forward /api/ws/* to the local workspace server, like the Pi's site server does.
        import http.client
        length = int(self.headers.get('Content-Length') or 0)
        body = self.rfile.read(length) if length else None
        headers = {k: v for k, v in self.headers.items() if k.lower() in ('authorization', 'content-type', 'origin')}
        try:
            conn = http.client.HTTPConnection(*WS_API, timeout=120)
            conn.request(self.command, self.path, body=body, headers=headers)
            res = conn.getresponse()
            data = res.read()
        except OSError:
            data, status = b'{"error":"The workspace server is not running."}', 502
            self.send_response(status)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        self.send_response(res.status)
        for k in ('Content-Type', 'Cache-Control', 'Content-Disposition', 'Content-Security-Policy', 'Referrer-Policy'):
            if res.getheader(k): self.send_header(k, res.getheader(k))
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)
    def do_POST(self):
        if self.path.startswith('/api/ws/'): return self.proxy_ws()
        self.send_error(405)
    do_PATCH = do_POST
    do_DELETE = do_POST
    def do_GET(self):
        if self.path.startswith('/api/ws/'): return self.proxy_ws()
        self.serve(False)
    def do_HEAD(self):
        self.serve(True)
    def serve(self, head_only):
        request_path = self.path.split('?', 1)[0]
        raw_query = self.path.partition('?')[2]
        if request_path in ADMIN_ALIASES:
            target = ADMIN_ALIASES[request_path]
            if raw_query and '?' not in target:
                target = f'{target}?{raw_query}'
            self.send_response(302)
            self.send_header('Location', target)
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            return
        query = '&'.join(part for part in raw_query.split('&') if part and not part.startswith('demo='))
        if request_path == '/' or query != raw_query:
            target = '/index.html' if request_path == '/' else request_path
            target = f'{target}?{query}' if query else target
            self.send_response(302)
            self.send_header('Location', target)
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            return
        if request_path == '/firebase-config.js':
            data = firebase_config_module().encode('utf-8')
            self.send_response(200)
            self.send_header('Content-Type', 'text/javascript; charset=utf-8')
            self.send_header('Content-Length', str(len(data)))
            self.send_header('Cache-Control', 'no-cache')
            self.end_headers()
            if not head_only:
                self.wfile.write(data)
            return
        path = FILES.get(request_path)
        if not path or not path.exists():
            page = ROOT / '404.html'
            if not page.exists():
                self.send_error(404)
                return
            data = page.read_bytes()
            self.send_response(404)
            self.send_header('Content-Type', 'text/html; charset=utf-8')
            self.send_header('Content-Length', str(len(data)))
            self.send_header('Cache-Control', 'no-cache')
            self.end_headers()
            if not head_only:
                self.wfile.write(data)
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

if __name__ == '__main__':
    print(f'MDI preview running at http://127.0.0.1:{PORT}/')
    ThreadingHTTPServer(('127.0.0.1', PORT), Handler).serve_forever()
