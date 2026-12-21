"""P1 regression: five static GETs plus a local, disposable Unix HTTP fixture."""
import hashlib
import http.client as http
import json
import os
from pathlib import Path
import socket
import socketserver
import threading
from http.server import BaseHTTPRequestHandler

ROOT = Path(__file__).resolve().parent / 'run'
HOST = 'khr-itpc.egov.iq'
FIXTURE = ROOT / 'fixture.sock'
COOKIE = 'preview=sample; HttpOnly; Secure; SameSite=Strict; Path=/functions/v1/mfa-session'
count = 0


def check(name, result):
    global count
    if not result:
        raise RuntimeError(name)
    count += 1
    print('OK', name)


class Preview(http.HTTPConnection):
    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(8)
        self.sock.connect(str(ROOT / 'gateway.sock'))


def request(path, method='GET', body=None, headers=None, baseline=False):
    conn = http.HTTPConnection('127.0.0.1', 80, timeout=8) if baseline else Preview(HOST)
    try:
        conn.request(method, path, body, {'Host': HOST, **(headers or {})})
        res = conn.getresponse()
        return res.status, {k.lower(): v for k, v in res.getheaders()}, res.read()
    finally:
        conn.close()


class Fixture(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, *args):
        pass

    def serve(self):
        data = self.rfile.read(int(self.headers.get('Content-Length', 0)))
        result = json.dumps([self.command, self.path, self.headers.get('Host'),
                             self.headers.get('X-Forwarded-Proto'),
                             hashlib.sha256(data).hexdigest()]).encode()
        status = 200
        extra = {}
        if self.path == '/functions/v1/mfa-session':
            extra['Set-Cookie'] = COOKIE
        elif self.path == '/realtime/v1/websocket':
            status, result = 101, b''
            extra = {'Connection': 'Upgrade', 'Upgrade': self.headers.get('Upgrade', '')}
        elif self.headers.get('Range') == 'bytes=0-3':
            status, result = 206, b'test'
            extra['Content-Range'] = 'bytes 0-3/10'
        elif self.command == 'OPTIONS':
            status, result = 204, b''
            extra['Access-Control-Allow-Origin'] = self.headers.get('Origin', '')
        self.send_response(status)
        for key, value in extra.items():
            self.send_header(key, value)
        for name in ('X-Kong-Preview', 'X-Supabase-Preview', 'X-Envoy-Preview', 'X-Powered-By'):
            self.send_header(name, 'fixture')
        self.send_header('Content-Length', str(len(result)))
        self.end_headers()
        self.wfile.write(result)
        self.close_connection = True

    do_GET = do_POST = do_OPTIONS = serve


def offline():
    code, _, data = request('/rest/v1/preview')
    check('fixture absent: no API fallback', code == 503 and
          json.loads(data) == {'code': 'PREVIEW_UNAVAILABLE'})


def main():
    os.umask(0o077)
    check('private socket directory', ROOT.stat().st_mode & 0o077 == 0)
    check('local P1 only', request('/_p1/ready')[2] == b'{"mode":"p1"}')
    for path in ('/', '/kiosk', '/band/', '/sw.js', '/registerSW.js'):
        status, headers, data = request(path)
        old, original, source = request(path, baseline=True)
        check('baseline ' + path, status == old == 200 and data == source and len(data) > 0
              and all(headers.get(k) == original.get(k) for k in ('content-type', 'cache-control'))
              and 'server' not in headers)
    check('static HEAD', request('/', 'HEAD')[0] == 200)
    check('read-only preview', request('/', 'POST')[0] == 405)
    offline()
    with socketserver.UnixStreamServer(str(FIXTURE), Fixture) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            for method, path, body in [
                ('GET', '/rest/v1/preview?limit=2', b''),
                ('POST', '/rest/v1/rpc/preview', b'{}'),
                ('POST', '/auth/v1/token', b'{}'),
                ('POST', '/functions/v1/mfa-session', b'{}'),
                ('POST', '/functions/v1/kiosk-auth', b'{}'),
                ('POST', '/storage/v1/object/preview', b'x' * 2097152),
            ]:
                code, headers, data = request(path, method, body)
                check('fixture ' + path, code == 200 and json.loads(data) ==
                      [method, path, HOST, 'https', hashlib.sha256(body).hexdigest()])
                check('header contract ' + path, 'date' in headers and
                      not any(k.startswith(('x-kong-', 'x-supabase-', 'x-envoy-', 'x-powered-by', 'server'))
                              for k in headers))
                if path.endswith('mfa-session'):
                    check('cookie attributes', headers.get('set-cookie') == COOKIE)
            code, headers, data = request('/storage/v1/object/preview', headers={'Range': 'bytes=0-3'})
            check('partial content', code == 206 and data == b'test' and headers.get('content-range') == 'bytes 0-3/10')
            code, headers, _ = request('/rest/v1/preview', 'OPTIONS', headers={'Origin': 'https://' + HOST})
            check('preflight', code == 204 and headers.get('access-control-allow-origin') == 'https://' + HOST)
            code, headers, _ = request('/realtime/v1/websocket', headers={'Upgrade': 'websocket', 'Connection': 'Upgrade'})
            check('HTTP upgrade only', code == 101 and headers.get('upgrade') == 'websocket')
        finally:
            server.shutdown()
            thread.join()
            FIXTURE.unlink()
    offline()
    print('PASS', count)


if __name__ == '__main__':
    main()
