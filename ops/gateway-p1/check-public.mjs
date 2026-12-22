// D265. From an external network only. No credentials, redirects, cookies or TLS overrides.
import https from 'node:https';
import assert from 'node:assert/strict';

const host = 'khr-itpc.egov.iq';
const thresholds = [1, 3, 7, 14, 30];
function alertLevel(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return 'EXPIRED_OR_INVALID';
  const days = thresholds.find(n => ms <= n * 86400000);
  return days ? 'RENEW_WITHIN_' + days + '_DAYS' : 'OK';
}
async function check(path) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const request = https.get({ hostname: host, path, agent: false, rejectUnauthorized: true,
      headers: { 'Cache-Control': 'no-cache' } }, res => {
      const cert = res.socket.getPeerCertificate(true);
      const visited = new Set();
      let expires = Date.parse(cert.valid_to);
      for (let c = cert; c?.fingerprint256 && !visited.has(c.fingerprint256); c = c.issuerCertificate) {
        visited.add(c.fingerprint256);
        expires = Math.min(expires, Date.parse(c.valid_to));
      }
      const tls = alertLevel(expires - Date.now());
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => {
        if (body.length + chunk.length > 1048576) res.destroy(new Error('oversize'));
        else body += chunk;
      });
      res.on('error', reject);
      res.on('end', () => {
        const versionPath = path === '/version.json';
        let version;
        if (versionPath) {
          try {
            const v = JSON.parse(body);
            if (Number.isSafeInteger(v.sequence) && v.sequence > 0 &&
                v.version === Math.floor(v.sequence / 100) + '.' + String(v.sequence % 100).padStart(2, '0'))
              version = v.version;
          } catch { /* a proxy error page is not a version */ }
        }
        const good = versionPath ? Boolean(version) :
          body.includes(path === '/kiosk' ? 'البصمة البايومترية العامة' : 'مديرية اتصالات كربلاء')
          && /\/assets\/main-[\w-]+\.js/.test(body);
        resolve({ path, http: res.statusCode, ok: res.statusCode === 200 && good && tls === 'OK',
          tls, certificate: cert.subject?.CN, validUntilUTC: cert.valid_to,
          chainDays: Math.floor((expires - Date.now()) / 86400000), fingerprint: cert.fingerprint256,
          version, ms: Date.now() - started });
      });
    });
    const deadline = setTimeout(() => request.destroy(Object.assign(new Error('timeout'), {code: 'TIMEOUT'})), 12000);
    request.on('close', () => clearTimeout(deadline));
    request.on('error', reject);
  });
}

if (process.argv.includes('--self-test')) {
  for (const days of thresholds) assert.equal(alertLevel(days * 86400000), 'RENEW_WITHIN_' + days + '_DAYS');
  assert.equal(alertLevel(30 * 86400000 + 1), 'OK');
  assert.equal(alertLevel(0), 'EXPIRED_OR_INVALID');
  assert.equal(alertLevel(NaN), 'EXPIRED_OR_INVALID');
  console.log('PASS certificate alert boundaries');
} else {
  const results = [];
  for (const path of ['/', '/kiosk', '/version.json']) {
    try { results.push(await check(path)); }
    catch (err) { results.push({ path, ok: false, error: err.code || 'INVALID_RESPONSE' }); }
  }
  const ok = results.every(r => r.ok);
  console.log(JSON.stringify({ checkedUTC: new Date().toISOString(), host, ok, results }));
  if (!ok) process.exitCode = 1;
}
