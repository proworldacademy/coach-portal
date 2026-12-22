'use strict';
/* R-030 (Plan, Section 1): "Activity log: every Admin action with who and when, so anyone can cover Gonzalo."
   Every Admin action that goes through the engine is written down as it succeeds: who, when, what in plain words, and on whom.
   The Admin page adds the few actions it does on its own (posting or reopening an attendance list).
   Kept: names and ids. Never kept: what was typed (message texts, notes), phones, e-mails of families, keys, amounts' card data.
   Readable by anyone who holds the Admin page; nobody can edit or delete a line from the app. */
const S = require('./stripe');

/* plain words per action; a route not listed is still logged, by its path */
const WORDS = {
  'attendance/walkin': 'Posted a drop-in walk-in from the Admin attendance list', 'attendance/walkin/undo': 'Took back the walk-ins of a reopened attendance list',
  'walkin/pay': 'Looked at or sent a walk-in payment link', 'walkin/autocharge': 'Ran the evening walk-in charges',
  'request/approve': 'Approved a family request', 'request/done': 'Marked a family request done', credit: 'Added a make-up credit',
  capacity: 'Changed a class capacity', sibling: 'Changed a sibling discount', refund: 'Refunded a charge', resume: 'Resumed a plan', hold: 'Put a plan on hold',
  cancel: 'Canceled a plan', plan: 'Changed a plan', record: 'Recorded a payment', charge: 'Charged a card', 'custom-plan': 'Set a custom plan',
  'enroll-link': 'Made an enrollment link', 'roster/remove': 'Removed a player record', 'catalog/sync': 'Synced the price catalog', 'prices/change': 'Changed a price',
  notices: 'Sent a parent notification', 'notices/cancel': 'Canceled a parent notification', 'notices/settings': 'Changed the notification settings',
  news: 'Posted parent news', 'news/remove': 'Removed a parent news post', announce: 'Sent an announcement', text: 'Sent a text to a family',
  'sms/send': 'Sent texts to families', 'sms/retry': 'Retried texts', 'sms/continue': 'Continued a text batch', 'sms/settings': 'Changed the text settings',
  'sms/optin': 'Changed a text consent', 'sms/optin-roster': 'Opted in the families on file', 'sms/hide': 'Removed a message from the list', 'sms/thread': 'Archived a text thread',
  'lesson/booked': 'Booked a private', 'lesson/cancelled': 'Canceled a private', 'family-privates/done': 'Marked a family private done', 'family-privates/mark': 'Marked a family private',
  'reportcard/release': 'Released a report card to the family, or took it back',
  'player/days': 'Changed a player\'s training days',
  'comp/set': 'Flagged a player free, guest or tryout', 'comp/decide': 'Decided a free, guest or tryout player', 'comp/clear': 'Took the free, guest or tryout flag off',
  'promos/add': 'Made a promo code', 'promos/end': 'Ended a promo code',
  'discounts/add': 'Wrote a named discount in the register', 'discounts/decide': 'Decided a named discount', 'discounts/end': 'Ended a named discount', 'discounts/apply': 'Put a named discount on a plan',
  'walkin/decide': 'Decided a free walk-in', 'walkin/settle': 'Settled a walk-in', 'attendance/alerts': 'Switched the attendance reminder',
  'users/ensure': 'Created a sign-in', 'users/reset': 'Sent a sign-in reset', 'users/password': 'Set a sign-in password', inapp: 'Changed an in-app account', 'inapp/invite': 'Invited a family to the app',
  'pbp/apply': 'Imported from Play by Point', 'monday/import': 'Imported contacts', 'renewals/approve': 'Approved renewals', 'renewals/settings': 'Switched renewal approval on or off', 'switch/update': 'Updated the Play by Point switch list', 'switch/import': 'Imported the Play by Point switch list',
  'contacts/sync': 'Synced the contacts', 'contacts/nudge': 'Nudged a family for contact details', 'waiting/alert': 'Set the owners\' alert for clients waiting', 'chatmood/run': 'Asked the AI what it would flag from the chats', backup: 'Ran a backup', 'backup/drive': 'Connected the Google Drive folder for the backups', 'backup/drive/run': 'Ran the copy to Google Drive', 'backup/stripe/run': 'Ran the Stripe copy for the backup (read only)', 'run-jobs': 'Ran the nightly jobs by hand',
  coachalerts: 'Changed the coach alerts', ai: 'Changed the AI key', 'voice/setup': 'Set up the phone line', 'voice/assign': 'Assigned a phone line', 'mail/test': 'Sent a test e-mail', 'notify-test': 'Sent a test alert'
};
/* asked with POST but nothing changes: not an action */
/* court-holds (F-109, Dec 20, 2026): the page asks which courts the engine holds on a day; opening Courts wrote "Changed a court hold" twice with no click */
const READS = new Set(['court-holds', 'pbp/preview', 'monday/preview', 'notices/count', 'dictate', 'brain', 'refund/charges', 'users/status', 'portal', 'coachalerts/link', 'activity/note', 'sms/test']);

const short = (v, n) => S.clean(v, n || 80);
/* F-117 (Dec 20, 2026): the log read "Refunded a charge · ch_3UoY…", "Approved a family request · 6LK01…" and "needs_approval".
   A record's id is not a name: it is left out. A status is written in plain words. */
const looksId = (v) => { const t = String(v || ''); return /^(ch|pi|py|in|sub|cus|re|cs|pm|il|ii)_/.test(t) || (!/\s/.test(t) && t.length >= 12 && /[0-9]/.test(t) && /[A-Za-z]/.test(t)) || /^[A-Za-z0-9]{20}$/.test(t); };   // the last one: a database id of 20 letters, with or without a digit
const STATUS = { needs_approval: 'waiting for an owner', to_bill: 'to charge', billed: 'charged', succeeded: 'done', requires_action: 'the bank asked the family to confirm', requires_payment_method: 'card declined', past_due: 'past due', paid: 'paid', open: 'open', void: 'closed', canceled: 'canceled', active: 'active', trialing: 'trial', ok: '' };
const plain = (v) => String(v || '').split(', ').map((w) => (Object.prototype.hasOwnProperty.call(STATUS, w) ? STATUS[w] : w.replace(/_/g, ' '))).filter(Boolean).join(', ');
function describe(route, body, out) {
  const key = String(route || '').replace(/^POST \/admin\//, '');
  if (READS.has(key)) return null;
  const b = body || {}, o = out || {};
  if (key === 'refund' && o.ask) return null;   // F-117: the first press only asks "are you sure"; the refund itself is the second press, logged once
  const what = WORDS[key] || (key.startsWith('test/') ? 'Ran a test step (' + key.slice(5) + ')' : 'Admin action: ' + key);
  const target = short(o.name || o.playerName || b.playerName || b.name || '', 80) || short(b.player || b.pid || b.playerId || '', 80) || (looksId(b.id || o.id) ? '' : short(b.id || o.id || '', 80));
  const extra = [];
  if (key === 'walkin/decide') extra.push(b.ok === false ? 'declined' : 'approved');
  if (key === 'comp/set' && b.kind) extra.push(String(b.kind).slice(0, 10));
  if (key === 'attendance/alerts') extra.push(b.on === true ? 'on' : 'off');
  if (typeof o.status === 'string' && o.status.length < 30 && key !== 'walkin/decide') extra.push(o.status);
  return { key, what, target, extra: plain(extra.join(', ')) };
}

async function write(db, who, route, body, out, now) {
  const d = describe(route, body, out); if (!d) return null;
  /* App Testing, Dec 18 (row 228): a line read "new-leo-m", the record's id. When the action names a player by id, the log keeps the player's name. */
  const b = body || {}; const pid = short(b.player || b.pid || b.playerId || '', 80);
  if (pid && d.target === pid) { try { const p = await db.doc('players/' + pid).get(); const nm = p.exists ? String((p.data() || {}).name || '') : ''; if (nm) d.target = short(nm, 80); } catch (e) { /* the id stays */ } }
  const at = now || Date.now(); const id = at + '_' + Math.random().toString(36).slice(2, 8);
  await db.doc('adminLog/' + id).set({ at, by: (who && who.email) || '', byName: (who && (who.name || who.email)) || '', key: d.key, what: d.what, target: d.target, extra: d.extra });
  return id;
}

/* an action the Admin page does on its own (it writes its lists itself): the page says what, in a fixed set of words */
const PAGE = { 'att-post': 'Posted an attendance list', 'att-reopen': 'Reopened an attendance list', 'att-coachmarks': 'Took the coaches\' marks into an attendance list' };
async function note(db, who, body, now) {
  const k = String((body && body.kind) || ''); if (!PAGE[k]) throw S.err(400, 'kind', 'Not an action this log knows.');
  const at = now || Date.now(); const id = at + '_' + Math.random().toString(36).slice(2, 8);
  await db.doc('adminLog/' + id).set({ at, by: (who && who.email) || '', byName: (who && (who.name || who.email)) || '', key: 'page/' + k, what: PAGE[k], target: short(body && body.target, 80), extra: '' });
  return { ok: true };
}

async function list(db, who, q) {
  const text = String((q && q.q) || '').toLowerCase().slice(0, 40); const limit = Math.min(300, Math.max(20, Number(q && q.limit) || 100));
  let rows = []; try { rows = (await db.collection('adminLog').get()).docs.map((d) => d.data() || {}); } catch (e) { rows = []; }
  rows.sort((a, b) => (b.at || 0) - (a.at || 0));
  if (text) rows = rows.filter((r) => [r.byName, r.what, r.target, r.extra].join(' ').toLowerCase().includes(text));
  /* F-117: lines written before the fix are shown the same way: no record ids, plain status words, and the "are you sure" press of a
     refund (same person, same words, within ten minutes of the refund itself) is not shown as a second refund. Nothing is deleted. */
  rows = rows.filter((r, i) => !(r.key === 'refund' && i > 0 && rows[i - 1].key === 'refund' && rows[i - 1].by === r.by && (rows[i - 1].at || 0) - (r.at || 0) < 10 * 60000));
  const lines = rows.slice(0, limit).map((r) => ({ at: r.at || 0, by: r.byName || '', what: r.what || '', target: looksId(r.target) ? '' : (r.target || ''), extra: plain(r.extra) }));
  /* F-117 (row 391): an old line can carry a player's roster id as the "on whom" ("new-leo-m"). A one-word target that is a player's
     id is shown as the player's name. At most 25 look-ups per reading; nothing is rewritten. */
  const ids = Array.from(new Set(lines.map((l) => l.target).filter((t) => t && !/\s/.test(t) && /^[a-z0-9][a-z0-9_-]{2,60}$/.test(t)))).slice(0, 25); const names = {};
  for (const id of ids) { try { const d = await db.doc('players/' + id).get(); const n = d.exists ? (d.data() || {}).name : ''; if (n) names[id] = String(n).slice(0, 80); } catch (e) { /* stays as written */ } }
  lines.forEach((l) => { if (names[l.target]) l.target = names[l.target]; });
  return { total: rows.length, lines };
}

module.exports = { describe, write, note, list, WORDS, READS, looksId, plain };
