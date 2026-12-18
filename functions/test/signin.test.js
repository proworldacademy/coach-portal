'use strict';
const test = require('node:test'); const assert = require('node:assert/strict');
const { fakeDb } = require('./fake-db'); const SIGNIN = require('../lib/signin'); const MAIL = require('../lib/mail');

function world(over) {
  const sent = []; let t = 1000000; const db = fakeDb({});
  const deps = Object.assign({ onFile: async (e) => e === 'maria@example.com', isTeam: async (e) => e === 'coach@example.com', mail: async (m) => { sent.push(m); }, now: () => t, code: () => '482913', login: async (e) => ({ pass: 'p-' + e }) }, over || {});
  return { db, deps, sent, tick: (ms) => { t += ms; } };
}

test('a parent on file gets a code and signs in with it, once', async () => {
  const w = world();
  assert.deepEqual(await SIGNIN.start(w.db, w.deps, ' Maria@Example.com '), { ok: true });
  assert.equal(w.sent.length, 1); assert.equal(w.sent[0].to, 'maria@example.com'); assert.match(w.sent[0].subject, /482 913/); assert.match(w.sent[0].text, /482 913/);
  assert.deepEqual(await SIGNIN.finish(w.db, w.deps, 'maria@example.com', '482 913'), { pass: 'p-maria@example.com' });
  w.tick(121000);   // the same code works again for two minutes (a lost answer); after that it is used up
  await assert.rejects(SIGNIN.finish(w.db, w.deps, 'maria@example.com', '482913'), (e) => e.status === 403);
});

test('an address that is not on file gets the same answer and no e-mail, and no code works', async () => {
  const w = world();
  assert.deepEqual(await SIGNIN.start(w.db, w.deps, 'stranger@example.com'), { ok: true });
  assert.equal(w.sent.length, 0);
  await assert.rejects(SIGNIN.finish(w.db, w.deps, 'stranger@example.com', '482913'), (e) => e.status === 403);
});

test('a team login never gets a code (its password must not be replaced)', async () => {
  const w = world();
  await assert.rejects(SIGNIN.start(w.db, w.deps, 'coach@example.com'), (e) => e.status === 409 && e.code === 'team');
  assert.equal(w.sent.length, 0);
});

test('a wrong code counts, five tries end it, ten minutes end it', async () => {
  const w = world(); await SIGNIN.start(w.db, w.deps, 'maria@example.com');
  for (let i = 0; i < 5; i++) await assert.rejects(SIGNIN.finish(w.db, w.deps, 'maria@example.com', '000000'), (e) => e.status === 403);
  await assert.rejects(SIGNIN.finish(w.db, w.deps, 'maria@example.com', '482913'), (e) => e.status === 429);
  const v = world(); await SIGNIN.start(v.db, v.deps, 'maria@example.com'); v.tick(SIGNIN.TTL + 1);
  await assert.rejects(SIGNIN.finish(v.db, v.deps, 'maria@example.com', '482913'), (e) => e.status === 403);
});

test('three codes in fifteen minutes, then wait', async () => {
  const w = world();
  for (let i = 0; i < 3; i++) { await SIGNIN.start(w.db, w.deps, 'maria@example.com'); w.tick(1000); }
  await assert.rejects(SIGNIN.start(w.db, w.deps, 'maria@example.com'), (e) => e.status === 429);
  w.tick(15 * 60 * 1000); assert.deepEqual(await SIGNIN.start(w.db, w.deps, 'maria@example.com'), { ok: true });
});

test('a failed e-mail leaves no code behind; a bad address is refused', async () => {
  const w = world({ mail: async () => { const e = new Error('down'); e.status = 502; throw e; } });
  await assert.rejects(SIGNIN.start(w.db, w.deps, 'maria@example.com'), (e) => e.status === 502);
  await assert.rejects(SIGNIN.finish(w.db, w.deps, 'maria@example.com', '482913'), (e) => e.status === 403);
  await assert.rejects(SIGNIN.start(w.db, w.deps, 'not-an-email'), (e) => e.status === 400);
});

test('mail: not set up is a clear 503; set up sends through the mailbox', async () => {
  await assert.rejects(MAIL.send(fakeDb({}), { to: 'a@example.com', subject: 's', text: 't' }), (e) => e.status === 503);
  const out = []; MAIL._useTransport((cfg) => ({ sendMail: async (m) => { out.push({ cfg, m }); } }));
  await MAIL.send(fakeDb({ 'settings/mail': { user: 'desk@example.com', pass: 'abcd efgh ijkl mnop' } }), { to: 'a@example.com', subject: 's', text: 't' });
  assert.equal(out[0].cfg.pass, 'abcdefghijklmnop'); assert.equal(out[0].m.from, 'ProWorld Academy <desk@example.com>'); MAIL._useTransport(null);
});

/* ---- the code by text message (Dec 18, 2026) ---- */
const textDeps = (o) => { const sent = []; return Object.assign({ sent, isTeam: async () => false, onFile: async () => true, phoneOf: async () => '+15615550100', text: async (to, body) => { sent.push({ to, body }); return true; }, now: () => 1000000, code: () => '123456' }, o || {}); };

test('text code: goes to the number on file, signs in once, same answer every time', async () => {
  const db = fakeDb({}); const d = textDeps();
  assert.deepEqual(await SIGNIN.startText(db, d, 'Parent@Example.com'), { ok: true });
  assert.equal(d.sent.length, 1); assert.equal(d.sent[0].to, '+15615550100'); assert.match(d.sent[0].body, /123 456/); assert.match(d.sent[0].body, /ten minutes/);
  const out = await SIGNIN.finish(db, { login: async (e) => ({ pass: 'p:' + e }), now: () => 1000500 }, 'parent@example.com', '123 456'); assert.equal(out.pass, 'p:parent@example.com');
  await assert.rejects(() => SIGNIN.finish(db, { login: async () => ({ pass: 'x' }), now: () => 1000500 + 121000 }, 'parent@example.com', '123456'), /not right|expired/);
});

test('text code: an unknown e-mail, no number on file, or texting off all answer the same and send nothing', async () => {
  for (const o of [{ onFile: async () => false }, { phoneOf: async () => '' }, { phoneOf: async () => { throw new Error('x'); } }, { text: async () => false }, { text: async () => { throw new Error('down'); } }]) {
    const db = fakeDb({}); const d = textDeps(o); const sentBefore = d.sent.length;
    assert.deepEqual(await SIGNIN.startText(db, d, 'parent@example.com'), { ok: true });
    if (!o.text) assert.equal(d.sent.length, sentBefore, 'nothing sent');
    await assert.rejects(() => SIGNIN.finish(db, { login: async () => ({ pass: 'x' }), now: () => 1000100 }, 'parent@example.com', '123456'), /not right|expired/, 'no code is left behind');
  }
});

test('text code: a team login is refused; three texts in fifteen minutes, and they do not use up the e-mail codes', async () => {
  await assert.rejects(() => SIGNIN.startText(fakeDb({}), textDeps({ isTeam: async () => true }), 'coach@example.com'), /team login/);
  const db = fakeDb({}); const d = textDeps(); const mails = []; const mailDeps = (t) => ({ isTeam: async () => false, onFile: async () => true, mail: async (m) => mails.push(m), now: () => t, code: () => '654321' });
  await SIGNIN.startText(db, d, 'parent@example.com'); await SIGNIN.startText(db, d, 'parent@example.com'); await SIGNIN.startText(db, d, 'parent@example.com');
  await assert.rejects(() => SIGNIN.startText(db, d, 'parent@example.com'), /text was just asked/);
  await SIGNIN.start(db, mailDeps(1000100), 'parent@example.com'); await SIGNIN.start(db, mailDeps(1000200), 'parent@example.com'); await SIGNIN.start(db, mailDeps(1000300), 'parent@example.com');
  await assert.rejects(() => SIGNIN.start(db, mailDeps(1000400), 'parent@example.com'), /just sent/);
  await assert.rejects(() => SIGNIN.startText(db, d, 'parent@example.com'), /text was just asked/, 'the e-mail codes did not reset the text count');
  assert.equal(d.sent.length, 3); assert.equal(mails.length, 3);
});

test('text code: a failed text does not cancel a code already sent by e-mail', async () => {
  const db = fakeDb({});
  await SIGNIN.start(db, { isTeam: async () => false, onFile: async () => true, mail: async () => {}, now: () => 1000000, code: () => '654321' }, 'parent@example.com');
  await SIGNIN.startText(db, textDeps({ phoneOf: async () => '' }), 'parent@example.com');
  const out = await SIGNIN.finish(db, { login: async () => ({ pass: 'ok' }), now: () => 1000300 }, 'parent@example.com', '654321'); assert.equal(out.pass, 'ok');
});

test('a right code whose answer was lost works again for two minutes, then never', async () => {
  const db = fakeDb({}); const deps = (t) => ({ isTeam: async () => false, onFile: async () => true, mail: async () => {}, now: () => t, code: () => '246810' }); let logins = 0; const fin = (t) => ({ login: async () => { logins++; return { pass: 'p' + logins }; }, now: () => t });
  await SIGNIN.start(db, deps(1000000), 'parent@example.com');
  assert.equal((await SIGNIN.finish(db, fin(1000500), 'parent@example.com', '246810')).pass, 'p1');
  assert.equal((await SIGNIN.finish(db, fin(1000500 + 60000), 'parent@example.com', '246 810')).pass, 'p2', 'the same code a minute later signs in again');
  await assert.rejects(() => SIGNIN.finish(db, fin(1000500 + 70000), 'parent@example.com', '111111'), /not right|expired/, 'another code does not');
  await assert.rejects(() => SIGNIN.finish(db, fin(1000500 + 121000), 'parent@example.com', '246810'), /not right|expired/, 'after two minutes it is used up');
  await SIGNIN.start(db, Object.assign(deps(1000500 + 30000), { code: () => '135790' }), 'parent@example.com');
  await assert.rejects(() => SIGNIN.finish(db, fin(1000500 + 40000), 'parent@example.com', '246810'), /not right|expired/, 'a new code retires the old one');
  assert.equal(logins, 2);
});

test('the sign-in form: a line about one e-mail goes away when another e-mail is typed (App Testing, Dec 18)', () => {
  const html = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'family', 'index.html'), 'utf8');
  assert.ok(html.includes('id="gate-err"'), 'the line on the sign-in form has a handle');
  const at = html.indexOf("eb.addEventListener('input'");
  assert.ok(at > 0, 'the e-mail box is watched');
  const fn = html.slice(at, at + 220);
  assert.ok(fn.includes("document.getElementById('gate-err')") && fn.includes('ge.remove()'));
  assert.ok(fn.includes('!==first.trim().toLowerCase()'), 'only when the e-mail is a different one');
});
