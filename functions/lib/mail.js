/* E-mail from the engine (Nov 14, 2026): one use so far — the sign-in code a parent types to open the family account (lib/signin.js).
   Sent through the academy's own mailbox over SMTP. The mailbox and its app password live in settings/mail (owners only, typed once on the
   Dashboard by an owner — never in a file, never in a chat): { user, pass, from?, host?, port? }. Not set up → a clear 503, nothing sent. */
'use strict';
const S = require('./stripe');
let transportFactory = null;                         // the tests swap the network out
let kept = null;
function _useTransport(fn) { transportFactory = fn; kept = null; }

async function config(db) {
  const snap = await db.doc('settings/mail').get(); const d = snap.exists ? (snap.data() || {}) : {};
  const user = String(d.user || '').trim(); const pass = String(d.pass || '').replace(/\s+/g, '');
  if (!user || !pass) throw S.err(503, 'mail', 'E-mail from PROWORLD is not set up yet.');
  return { user, pass, from: String(d.from || '').trim() || `ProWorld Academy <${user}>`, host: String(d.host || 'smtp.gmail.com'), port: Number(d.port) || 465 };
}
async function ready(db) { try { await config(db); return true; } catch (e) { return false; } }

async function send(db, msg) {
  const c = await config(db);
  /* Dec 18, 2026: one open line to the mail server is kept and used again while this server instance lives. Before, every e-mail
     opened a new line and logged in again, and a sign-in code took about 11 seconds. Measured on the live app with the line kept:
     1.2 and 1.5 seconds (App Testing, 8:47 AM); the first e-mail after a publish still takes the long way once. A line that went
     stale is replaced and the e-mail is tried once more, and no send waits longer than the time limits below.
     (Taken back for a few minutes by PR 282 on a wrong reading of a slow first sign-in right after a publish; restored.) */
  const make = transportFactory || ((cfg) => require('nodemailer').createTransport({ host: cfg.host, port: cfg.port, secure: cfg.port === 465, pool: true, maxConnections: 2, auth: { user: cfg.user, pass: cfg.pass }, connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 20000 }));
  const key = [c.host, c.port, c.user, c.pass.length, c.pass.slice(-2)].join('|');
  const letter = { from: c.from, to: msg.to, subject: msg.subject, text: msg.text, html: msg.html };
  const line = (fresh) => { if (fresh || !kept || kept.key !== key || kept.make !== make) { try { if (kept && kept.t && kept.t.close) kept.t.close(); } catch (e) { /* already closed */ } kept = { key, make, t: make(c) }; } return kept.t; };
  try { const reused = !!(kept && kept.key === key && kept.make === make); try { await line(false).sendMail(letter); } catch (e) { if (!reused) throw e; await line(true).sendMail(letter); } }
  catch (e) { kept = null; console.error('mail: send failed', (e && e.code) || '', (e && e.responseCode) || ''); throw S.err(502, 'mail', 'The e-mail could not be sent. Try again in a minute.'); }
  return { sent: true };
}
module.exports = { send, ready, _useTransport };
