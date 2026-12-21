'use strict';
/* What buzzes a parent's phone (owners' call, Dec 20, 2026, points 18 and 19).
   Everything the app tells a family is kept behind the bell. A phone notification is sent only for the kinds below that are switched on.
   On unless the family switches it off: a rain out, a request answered (a make-up approved or refused), a payment (card declined, a
   drop-in or private charged), a package or make-up about to run out, a message from the coach.
   Off unless the family switches it on: schedule confirmations (a day booked, changed, taken off; a private confirmed).
   The family's choice is familyPrefs/<e-mail>.<key> (true or false). Staff notifications are not touched: only a notice that opens the
   family page (url /family...) and carries one of these tags is looked at. A ringing call is never held back. */
const KINDS = [
  { k: 'rain', on: true, tags: /^rain(-|$)/, label: 'Rain outs', d: 'A session called off for rain, and the make-up you get.' },
  { k: 'answers', on: true, tags: /^(makeup$|request(-|$))/, label: 'Requests answered', d: 'A make-up or another request approved or refused.' },
  { k: 'pay', on: true, tags: /^(payment$|walkin$|private-bill-)/, label: 'Payments', d: 'A card that did not go through, a drop-in or a private charged.' },
  { k: 'pack', on: true, tags: /^(pack-|credit-)/, label: 'About to run out', d: 'Sessions left in a package, make-ups to use before the month ends.' },
  { k: 'coach', on: true, tags: /^chat-/, label: 'Messages from the coach', d: 'A new message in the chat with the coach.' },
  { k: 'sched', on: false, tags: /^(schedule$|plan$|swap$|coach-change$|away-|week-|extra-|makeup-|private-)/, label: 'Schedule confirmations', d: 'A day booked, changed or taken off, a private confirmed or canceled.' },
];
const KEYS = KINDS.map((x) => x.k);
function kindOf(note) {
  if (!note || note.ring === true) return '';
  if (!/^\/family/.test(String(note.url || ''))) return '';
  const tag = String(note.tag || ''); const hit = KINDS.find((x) => x.tags.test(tag));
  return hit ? hit.k : '';
}
function wants(prefs, k) { const x = KINDS.find((y) => y.k === k); if (!x) return true; const v = (prefs || {})[k]; return typeof v === 'boolean' ? v : x.on; }
function prefsOf(p) { const out = {}; KINDS.forEach((x) => { out[x.k] = wants(p, x.k); }); return out; }
const list = () => KINDS.map((x) => ({ k: x.k, label: x.label, d: x.d, on: x.on }));
module.exports = { KINDS, KEYS, kindOf, wants, prefsOf, list };
