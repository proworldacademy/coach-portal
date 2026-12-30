/* Books, "Top renters" (F-115 note, Dec 20, 2026): the court rentals families book and pay in the app live in `rentals`
   (lib/schedule.js, Parents and Payments). Books only counted the bookings the front desk types on the court grid, so it said
   "No court rentals yet" while $20 rentals were being paid. This reads the app's rentals, read only, grouped by who rented. */
'use strict';
const etDay = (ms) => { try { return new Date(Number(ms)).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }); } catch (e) { return ''; } };
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
async function top(db) {
  let docs = []; try { docs = (await db.collection('rentals').get()).docs; } catch (e) { docs = []; }
  const by = {}; let n = 0, cents = 0; const rows = [];
  for (const d of docs) { const x = d.data() || {}; if (x.status !== 'confirmed') continue;   // paid, or free for an academy family; never a pending or canceled one
    const name = String(x.name || x.email || 'Unknown').slice(0, 80); const r = by[name] || (by[name] = { name, n: 0, hours: 0, cents: 0 });
    r.n++; r.hours += (Number(x.dur) || 60) / 60; r.cents += Number(x.price) || 0; n++; cents += Number(x.price) || 0;
    /* F-163 (Dec 22, 2026): a paid rental is also one line of Books, on the day it was paid */
    if (Number(x.price) > 0) rows.push({ kind: 'court', id: d.id, date: (x.paidAt && etDay(x.paidAt)) || (isDate(x.date) ? x.date : ''), name, cents: Number(x.price), what: String(x.courtName || 'Court').slice(0, 60), day: isDate(x.date) ? x.date : '', minutes: Number(x.dur) || 60, ref: String(x.intent || d.id).slice(0, 80) }); }
  /* F-163: the private lessons charged in the app when the coach taps Lesson done (familyPrivates, bill.state 'paid'; not one an owner marked paid outside the app, bill.hand). Read only. */
  let pv = []; try { pv = (await db.collection('familyPrivates').get()).docs; } catch (e) { pv = []; }
  for (const d of pv) { const x = d.data() || {}; const b = x.bill || {}; if (b.state !== 'paid' || b.hand === true || !(Number(b.cents) > 0) || x.status === 'canceled') continue;
    rows.push({ kind: 'private', id: d.id, date: (b.at && etDay(b.at)) || (isDate(x.date) ? x.date : ''), name: String(x.playerName || x.name || 'Private lesson').slice(0, 80), cents: Number(b.cents), what: 'Private lesson' + ((x.coach || x.coachName) ? ' · ' + String(x.coach || x.coachName).slice(0, 40) : ''), day: isDate(x.date) ? x.date : '', minutes: Number(x.dur) || 60, ref: String(b.intent || d.id).slice(0, 80) }); }
  rows.sort((a, b) => String(b.date).localeCompare(String(a.date)));
  return { count: n, cents, renters: Object.values(by).sort((a, b) => b.cents - a.cents || b.n - a.n).slice(0, 50), rows: rows.slice(0, 2000) };
}
/* F-163: the Books list as a sheet. One line per payment. The fee is the page's estimate and the column says so; the real fee and the
   payout of each payment are at Stripe and are the next step. */
const q = (v) => { let t = String(v == null ? '' : v); if (/^[=+\-@\t\r]/.test(t)) t = "'" + t; return '"' + t.replace(/"/g, '""') + '"'; };   // a cell never starts a formula
function csv(rows) {
  const head = ['Date', 'Customer', 'Item', 'QuickBooks class', 'Amount', 'Stripe fee (estimate)', 'Net (estimate)', 'Reference', 'Detail'];
  const m = (n) => (Math.round((Number(n) || 0) * 100) / 100).toFixed(2);
  return [head.join(',')].concat((rows || []).map((r) => [q(r.date), q(r.customer), q(r.item), q(r.cls), m(r.amount), m(r.fee), m((Number(r.amount) || 0) - (Number(r.fee) || 0)), q(r.ref), q(r.detail)].join(','))).join('\r\n');
}
module.exports = { top, csv };
