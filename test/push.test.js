// Sends a real Web Push message with the web-push library to a local HTTPS
// "push service", then checks it the way a browser's push service and the
// browser would: the VAPID signature must verify and the payload must
// decrypt (RFC 8291 aes128gcm) back to what Raju sent.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createPush } from '../src/push.js';
import { openStore } from '../src/store.js';

const b64url = (buf) => Buffer.from(buf).toString('base64url');

function selfSignedCert() {
  const dir = mkdtempSync(path.join(tmpdir(), 'raju-push-'));
  try {
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1',
      '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1',
      '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'),
    ], { stdio: 'ignore' });
    return { key: readFileSync(path.join(dir, 'key.pem')), cert: readFileSync(path.join(dir, 'cert.pem')) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Browser side of RFC 8291: decrypt an aes128gcm push message body. */
function decryptPush(body, uaEcdh, authSecret) {
  const salt = body.subarray(0, 16);
  const idlen = body[20];
  const asPublic = body.subarray(21, 21 + idlen);
  const ciphertext = body.subarray(21 + idlen);
  const ecdhSecret = uaEcdh.computeSecret(asPublic);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaEcdh.getPublicKey(), asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', ecdhSecret, authSecret, keyInfo, 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const decipher = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(ciphertext.subarray(ciphertext.length - 16));
  const padded = Buffer.concat([decipher.update(ciphertext.subarray(0, ciphertext.length - 16)), decipher.final()]);
  const end = padded.lastIndexOf(2); // last-record delimiter, then zero padding
  return padded.subarray(0, end).toString('utf8');
}

function verifyVapid(authorization, expectedAudience) {
  const m = /^vapid t=([^,]+),\s*k=(.+)$/.exec(authorization);
  assert.ok(m, `unexpected Authorization header: ${authorization}`);
  const [jwt, publicKeyB64] = [m[1], m[2]];
  const [h, p, s] = jwt.split('.');
  const header = JSON.parse(Buffer.from(h, 'base64url'));
  const claims = JSON.parse(Buffer.from(p, 'base64url'));
  assert.equal(header.alg, 'ES256');
  assert.equal(claims.aud, expectedAudience);
  assert.ok(claims.exp > Date.now() / 1000);
  const raw = Buffer.from(publicKeyB64, 'base64url');
  const key = crypto.createPublicKey({
    key: { kty: 'EC', crv: 'P-256', x: b64url(raw.subarray(1, 33)), y: b64url(raw.subarray(33, 65)) },
    format: 'jwk',
  });
  const ok = crypto.verify('sha256', Buffer.from(`${h}.${p}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url'));
  assert.ok(ok, 'VAPID JWT signature must verify with the public key');
  return { claims, publicKeyB64 };
}

test('web-push delivers a VAPID-signed, encrypted notification that decrypts to the payload', async () => {
  const { key, cert } = selfSignedCert();
  const received = [];
  const server = https.createServer({ key, cert }, (req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      received.push({ path: req.url, headers: req.headers, body: Buffer.concat(chunks) });
      res.writeHead(201).end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  // What the browser would create when the user allows notifications.
  const uaEcdh = crypto.createECDH('prime256v1');
  uaEcdh.generateKeys();
  const authSecret = crypto.randomBytes(16);
  const subscription = {
    endpoint: `https://localhost:${port}/push/device-123`,
    p256dh: b64url(uaEcdh.getPublicKey()),
    auth: b64url(authSecret),
  };

  const store = openStore(':memory:');
  const push = createPush({
    store,
    config: { vapidSubject: 'mailto:test@example.com', pushAgent: new https.Agent({ ca: cert }) },
    logger: { info() {} },
  });
  const payload = { title: 'Raju: Ravi ne kaam diya', body: 'Ravi ne aapko kaam diya hai: "project complete karo" — kal shaam 5 baje tak.' };
  try {
    const result = await push.send(subscription, payload);
    assert.equal(result.statusCode, 201);
  } finally {
    server.close();
    store.close();
  }

  assert.equal(received.length, 1);
  const req = received[0];
  assert.equal(req.path, '/push/device-123');
  assert.equal(req.headers['content-encoding'], 'aes128gcm');
  assert.equal(req.headers.ttl, String(12 * 60 * 60));
  assert.equal(req.headers.urgency, 'high');
  const { claims, publicKeyB64 } = verifyVapid(req.headers.authorization, `https://localhost:${port}`);
  assert.equal(claims.sub, 'mailto:test@example.com');
  assert.equal(publicKeyB64, push.publicKey);
  assert.deepEqual(JSON.parse(decryptPush(req.body, uaEcdh, authSecret)), payload);
});

test('VAPID keys are generated once and reused after a restart', () => {
  const store = openStore(':memory:');
  const a = createPush({ store, config: { vapidSubject: 'mailto:x@example.com' }, logger: { info() {} } });
  const b = createPush({ store, config: { vapidSubject: 'mailto:x@example.com' }, logger: { info() {} } });
  assert.equal(a.publicKey, b.publicKey);
  assert.equal(Buffer.from(a.publicKey, 'base64url').length, 65);
  store.close();
});
