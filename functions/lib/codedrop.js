/* THE CODE OF THE OTHER REPOSITORIES IN THE BACKUP (owner, Dec 20, 2026: "Olivia's code and the marketing tools: back them up now").
   coach-portal writes its own code copy from its publish workflow, with the Firebase deploy key it already has. The other
   repositories (proworld-concierge, proworld-marketing-dashboard) have no such key, and none is added: their small backup workflow
   proves who it is with GitHub's own signed token (OIDC), made fresh for every run. The engine checks the signature with GitHub's
   public keys, that the token was made for this engine, that it comes from one of the listed repositories of proworldacademy and
   from its main branch, and only then takes the file (a git bundle) into the backups bucket: code/<repo>/<day>-<commit>.bundle.
   No secret is stored in any repository for this. */
'use strict';
const crypto = require('crypto');
const ISSUER = 'https://token.actions.githubusercontent.com';
const AUDIENCE = 'proworld-backup';
const REPOS = ['proworldacademy/proworld-concierge', 'proworldacademy/proworld-marketing-dashboard'];
const MAX = 30 * 1024 * 1024;   // a request to the engine cannot be larger than about 32 MB
const b64 = (s) => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
const err = (status, code, message) => { const e = new Error(message); e.status = status; e.code = code; return e; };

let KEYS = null, KEYS_AT = 0;
async function keysOf(fetchFn) { if (KEYS && Date.now() - KEYS_AT < 3600000) return KEYS; const r = await (fetchFn || fetch)(ISSUER + '/.well-known/jwks'); if (!r.ok) throw err(503, 'keys', 'GitHub\'s keys could not be read.'); KEYS = (await r.json()).keys || []; KEYS_AT = Date.now(); return KEYS; }

/* the token → its claims, or a refusal */
async function verify(token, deps) {
  const p = String(token || '').split('.'); if (p.length !== 3) throw err(401, 'token', 'No valid token.');
  let head, c; try { head = JSON.parse(b64(p[0]).toString('utf8')); c = JSON.parse(b64(p[1]).toString('utf8')); } catch (e) { throw err(401, 'token', 'No valid token.'); }
  if (head.alg !== 'RS256') throw err(401, 'token', 'No valid token.');
  const keys = (deps && deps.keys) || await keysOf(deps && deps.fetch); const jwk = keys.find((k) => k.kid === head.kid); if (!jwk) throw err(401, 'token', 'No valid token.');
  const ok = crypto.createVerify('RSA-SHA256').update(p[0] + '.' + p[1]).verify(crypto.createPublicKey({ key: jwk, format: 'jwk' }), b64(p[2]));
  if (!ok) throw err(401, 'token', 'No valid token.');
  const now = Math.floor(((deps && deps.now) || Date.now()) / 1000);
  if (c.iss !== ISSUER || c.aud !== AUDIENCE || !(c.exp > now) || (c.nbf && c.nbf > now + 60)) throw err(401, 'token', 'No valid token.');
  if (c.repository_owner !== 'proworldacademy' || !REPOS.includes(c.repository)) throw err(403, 'repo', 'This repository is not on the backup list.');
  if (c.ref !== 'refs/heads/main') throw err(403, 'branch', 'Only the main branch is backed up.');
  return c;
}

/* take the bundle: req headers + raw bytes → the file in the bucket */
async function take(headers, bytes, deps) {
  const auth = String((headers && (headers.authorization || headers.Authorization)) || ''); const c = await verify(auth.replace(/^Bearer\s+/i, ''), deps);
  if (!Buffer.isBuffer(bytes) || bytes.length < 100) throw err(400, 'file', 'No file came.');
  if (bytes.length > MAX) throw err(413, 'file', 'The file is too large for this route.');
  const head = bytes.subarray(0, 20).toString('latin1'); if (!/^# v[23] git bundle/.test(head)) throw err(400, 'file', 'That is not a git bundle.');
  const repo = c.repository.split('/')[1]; const sha = String(c.sha || '').replace(/[^0-9a-f]/g, '').slice(0, 7) || 'unknown';
  const day = new Date((deps && deps.now) || Date.now()).toISOString().slice(0, 10); const name = `code/${repo}/${day}-${sha}.bundle`;
  const b = (deps && deps.bucket) || new (require('@google-cloud/storage').Storage)().bucket(require('./backup').BUCKET);
  await b.file(name).save(bytes, { contentType: 'application/octet-stream', resumable: false });
  return { ok: true, file: name, bytes: bytes.length };
}
/* A repository too large for one request (Olivia's is about 28 MB): after the same check of the token, the engine opens an upload
   in the bucket and hands back its one-time address. The workflow sends the file straight there. The address works for that one
   file only and names no key. */
async function start(headers, deps) {
  const auth = String((headers && (headers.authorization || headers.Authorization)) || ''); const c = await verify(auth.replace(/^Bearer\s+/i, ''), deps);
  const repo = c.repository.split('/')[1]; const sha = String(c.sha || '').replace(/[^0-9a-f]/g, '').slice(0, 7) || 'unknown';
  const day = new Date((deps && deps.now) || Date.now()).toISOString().slice(0, 10); const name = `code/${repo}/${day}-${sha}.bundle`;
  const b = (deps && deps.bucket) || new (require('@google-cloud/storage').Storage)().bucket(require('./backup').BUCKET);
  const [upload] = await b.file(name).createResumableUpload({ metadata: { contentType: 'application/octet-stream' } });
  return { ok: true, file: name, upload };
}
module.exports = { take, start, verify, REPOS, AUDIENCE, ISSUER };
