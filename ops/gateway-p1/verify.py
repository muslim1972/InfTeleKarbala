"""Read-only P1 resource parity and disposable Unix API simulation. No credentials."""
import base64
import hashlib
import http.client as http
import json
import os
from pathlib import Path
import re
import socket
import socketserver
import threading
import time
from html.parser import HTMLParser
from http.server import BaseHTTPRequestHandler
from urllib.parse import urljoin, urlsplit

ROOT = Path(__file__).resolve().parent / 'run'
HOST = 'khr-itpc.egov.iq'
FIXTURE = ROOT / 'fixture.sock'
COOKIE = 'preview=sample; HttpOnly; Secure; SameSite=Strict; Path=/functions/v1/mfa-session'
count = 0
MODELS = ('tiny_face_detector', 'ssd_mobilenetv1', 'face_recognition', 'face_landmark_68')
STATIC = {
    '/', '/kiosk', '/band/', '/index.html', '/version.json', '/manifest.json',
    '/manifest-kiosk.json', '/sw.js', '/sw-kiosk.js', '/registerSW.js', '/error-handler.js',
    '/favicon.ico', '/OneSignalSDK.page.js', '/OneSignalSDKWorker.js',
    '/band/registerSW.js', '/band/sw.js', '/band/manifest.json',
    '/audio/kiosk/punch_success.mp3', '/audio/kiosk/punch_retry.mp3',
}
for model in MODELS:
    STATIC.update('/models/face-api/' + model + suffix for suffix in ('_model-weights_manifest.json', '_model.bin'))
ASSET = re.compile(r'/(?:band/)?assets/[A-Za-z0-9_][A-Za-z0-9_.-]*\.(?:js|css|woff2?|ttf|svg|png|webp)')
ICON = re.compile(r'/(?:band/[A-Za-z0-9_-]+\.(?:ico|png|svg|webmanifest)|(?:kiosk-)?icon-(?:192|512)\.png)')


def allowed(path):
    return path in STATIC or ASSET.fullmatch(path) or ICON.fullmatch(path)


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
    if baseline and (not allowed(path) or method != 'GET' or headers or body is not None):
        raise ValueError('baseline accepts only approved static GETs')
    conn = http.HTTPConnection('127.0.0.1', 80, timeout=8) if baseline else Preview(HOST)
    try:
        conn.request(method, path, body, {'Host': HOST, **(headers or {})})
        res = conn.getresponse()
        data = res.read(8 * 1024 * 1024 + 1)
        if len(data) > 8 * 1024 * 1024:
            raise RuntimeError('unexpected resource size')
        return res.status, {k.lower(): v for k, v in res.getheaders()}, data
    finally:
        conn.close()


class Entrypoint(HTMLParser):
    def __init__(self):
        super().__init__()
        self.urls = set()
        self.version = None

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == 'meta' and attrs.get('name') == 'app-release':
            self.version = attrs.get('content')
        url = attrs.get('src') if tag == 'script' else attrs.get('href') if tag == 'link' else None
        if url and attrs.get('rel') != 'canonical':
            self.urls.add(url)


def local_path(page, url):
    target = urlsplit(urljoin('https://' + HOST + page, url))
    if target.scheme != 'https' or target.netloc != HOST:
        return None
    if not allowed(target.path):
        raise RuntimeError('unapproved static dependency on ' + page)
    # Retain only the path. Never replay data from rendered arguments or fragments.
    return target.path


def check_resources():
    seen = set()
    total = 0

    def compare(path):
        nonlocal total
        if not allowed(path) or len(seen) >= 150:
            raise RuntimeError('static verification budget or path exceeded')
        seen.add(path)
        time.sleep(0.06)  # One pair at a time; no burst at Kong.
        status, headers, data = request(path)
        old, original, source = request(path, baseline=True)
        total += len(data)
        content_type = headers.get('content-type', '').lower()
        is_html = path in ('/', '/kiosk', '/band/', '/index.html')
        check('baseline ' + path, status == old == 200 and data == source and len(data) > 0
              and total <= 48 * 1024 * 1024 and bool(content_type)
              and (('text/html' in content_type) == is_html)
              and (not path.endswith('.js') or 'javascript' in content_type)
              and (not path.endswith('.css') or 'text/css' in content_type)
              and all(headers.get(k) == original.get(k) for k in ('content-type', 'cache-control'))
              and 'server' not in headers and 'set-cookie' not in headers)
        return data

    release = json.loads(compare('/version.json'))
    check('version format', bool(re.fullmatch(r'\d+\.\d{2}', release['version']))
          and int(release['version'].replace('.', '')) == release['sequence'])
    required = {'/sw-kiosk.js', '/OneSignalSDKWorker.js', '/audio/kiosk/punch_success.mp3',
                '/audio/kiosk/punch_retry.mp3'}
    for entry in ('/', '/kiosk', '/band/'):
        page = Entrypoint()
        page.feed(compare(entry).decode('utf-8'))
        paths = {local_path(entry, u) for u in page.urls} - {None}
        if entry != '/band/':
            check('release ' + entry, page.version == release['version'])
        else:
            check('band entry', any(p.startswith('/band/assets/') and p.endswith('.js') for p in paths))
        check('entry script ' + entry, any(p.endswith('.js') and ASSET.fullmatch(p) for p in paths))
        required.update(paths)
    for name, scope in (('/manifest.json', '/'), ('/manifest-kiosk.json', '/kiosk')):
        manifest = json.loads(compare(name))
        check('installed scope ' + name, manifest.get('scope') == scope and manifest.get('start_url') == scope)
        required.update(local_path(name, icon['src']) for icon in manifest['icons'])
    worker = compare('/sw.js')
    precache = {local_path('/', u) for u in re.findall(r'"url"\s*:\s*"([^"]+)"', worker.decode())}
    check('PWA precache', '/index.html' in precache and '/manifest.json' in precache)
    required.update(precache - {None})
    main = next(p for p in required if p and re.fullmatch(r'/assets/main-[\w-]+\.js', p))
    bundles = set(re.findall(r'(?:assets/|\./)((?:KioskPage|kioskService|Login|GovernorateSelection)-[\w-]+\.js)',
                             compare(main).decode()))
    check('lazy kiosk and login', all(any(f.startswith(name + '-') for f in bundles)
                                      for name in ('KioskPage', 'Login')))
    required.update('/assets/' + filename for filename in bundles)
    for model in MODELS:
        base = '/models/face-api/' + model + '_model'
        manifests = json.loads(compare(base + '-weights_manifest.json'))
        check('model shards ' + model, {p for item in manifests for p in item['paths']} == {model + '_model.bin'})
        required.add(base + '.bin')
    for path in sorted(required - seen - {None}):
        compare(path)
    # Confirm the release did not change during verification.
    check('version cache buster', request('/version.json?t=1')[2] == request('/version.json', baseline=True)[2]
          and json.loads(request('/version.json')[2]) == release)
    print('STATIC', len(seen), 'resources', total, 'bytes', 'release', release['version'])


def websocket_accept(key):
    # RFC 6455 §4.2.2 handshake, only for our throwaway synthetic endpoint.
    challenge = (key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').encode('ascii')
    return base64.b64encode(hashlib.sha1(challenge).digest()).decode('ascii')


def frame(opcode, payload, masked=False):
    if len(payload) > 125:
        raise ValueError('only short synthetic messages')
    key = os.urandom(4) if masked else b''
    if masked:
        payload = bytes(b ^ key[i % 4] for i, b in enumerate(payload))
    return bytes([0x80 | opcode, (0x80 if masked else 0) | len(payload)]) + key + payload


def read_frame(reader, masked):
    header = reader.read(2)
    if len(header) != 2 or bool(header[1] & 0x80) != masked or header[0] & 0xf0 != 0x80:
        raise RuntimeError('invalid synthetic frame header')
    length = header[1] & 0x7f
    if length > 125:
        raise RuntimeError('oversized synthetic frame')
    key = reader.read(4) if masked else b''
    data = reader.read(length)
    if len(data) != length or (masked and len(key) != 4):
        raise RuntimeError('incomplete synthetic frame')
    if masked:
        data = bytes(b ^ key[i % 4] for i, b in enumerate(data))
    return header[0] & 15, data


def websocket_test():
    key = base64.b64encode(os.urandom(16)).decode('ascii')
    conn = Preview(HOST)
    try:
        conn.request('GET', '/realtime/v1/websocket', headers={
            'Upgrade': 'websocket', 'Connection': 'Upgrade', 'Origin': 'https://' + HOST,
            'Sec-WebSocket-Key': key, 'Sec-WebSocket-Version': '13',
        })
        response = conn.getresponse()
        check('WebSocket upgrade', response.status == 101
              and response.getheader('Upgrade') == 'websocket'
              and response.getheader('Sec-WebSocket-Accept') == websocket_accept(key))
        with conn.sock.makefile('rb') as stream:
            for opcode, reply, message in ((1, 1, 'تجربة'.encode()), (9, 10, b'p1'), (8, 8, b'\x03\xe8')):
                conn.sock.sendall(frame(opcode, message, masked=True))
                check('WebSocket response ' + str(reply), read_frame(stream, False) == (reply, message))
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
            self.connection.settimeout(6)
            if (self.headers.get('Upgrade') != 'websocket' or self.headers.get('Connection', '').lower() != 'upgrade'
                    or self.headers.get('Origin') != 'https://' + HOST
                    or self.headers.get('Sec-WebSocket-Version') != '13'):
                self.send_error(400)
                return
            self.send_response(101)
            self.send_header('Connection', 'Upgrade')
            self.send_header('Upgrade', 'websocket')
            self.send_header('Sec-WebSocket-Accept', websocket_accept(self.headers['Sec-WebSocket-Key']))
            self.end_headers()
            for sent, reply in ((1, 1), (9, 10), (8, 8)):
                opcode, message = read_frame(self.rfile, True)
                if opcode != sent:
                    raise RuntimeError('unexpected synthetic frame sequence')
                self.wfile.write(frame(reply, message))
            self.close_connection = True
            return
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
    check_resources()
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
            websocket_test()
        finally:
            server.shutdown()
            thread.join()
            FIXTURE.unlink()
    offline()
    print('PASS', count)


if __name__ == '__main__':
    main()
