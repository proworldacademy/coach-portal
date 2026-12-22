/* Changing a price from the Programs & prices page (owner, Dec 22, 2026: "the price editing now").

   WHAT CAN BE CHANGED HERE: the prices paid ONCE: a week, a session pack, a single session, the Spring semester, a camp option, a
   lesson package. Nobody is on one of these the way a family is on a monthly plan, so a new price only matters to the next sale.

   ALSO (Lorenzo, Dec 22, 2026): the court rental price an hour (one price, everybody pays it) and each coach's hourly rate for a
   private lesson. Neither is a Stripe price: a court and a private are charged by amount, so the change is the app's own number
   and nothing is written to Stripe. A private already booked keeps the price it was booked at.

   WHAT CANNOT, ON PURPOSE: a monthly plan, a court membership. A monthly plan is read by its
   Stripe lookup key in the renewal list, the break credit and the start-month proration; moving that key to a new price would take
   the families already on the plan out of those jobs. That needs its own step (and an owner's rule on what happens to the families
   already enrolled), not a text box.

   HOW: the catalog in code stays the base. A change is (1) a new Stripe price of the new amount that takes over the lookup key (the
   old price stays in Stripe for the receipts already written), then (2) a line in settings/prices, which every engine instance lays
   over the catalog. If (2) fails after (1), the catalog and Stripe disagree and the engine refuses to sell that line ("not sold until
   they agree"): nothing is ever charged at a price the owner did not type. Owners only; every change is kept in priceChanges. */
const CAT = require('./catalog');
const S = require('./stripe');

const TTL = 20 * 1000;
let loadedAt = 0;

/* every price that may be changed: lookup → { lookup, group, label, per, refs: [[object, field]] } (a line two programs share is one entry) */
function build() {
  const out = {};
  const lines = CAT.oneTimeLines();
  const put = (lookup, group, label, per, ref) => {
    if (!lookup || (lines[lookup] && lines[lookup].byProduct)) return;
    (out[lookup] = out[lookup] || { lookup, group, label, per, refs: [] }).refs.push(ref);
  };
  for (const p of CAT.PROGRAMS) {
    const g = CAT.display(p.short || p.name);
    for (const w of p.weekly || []) if (!w.legacy) put(w.lookup, g, w.label, 'a week', w);
    for (const k of p.packs || []) if (!k.legacy) put(k.lookup, g, k.label, 'once', k);
    for (const m of p.semester || []) put(m.lookup, g, 'Spring semester · ' + (m.label || m.days + ' days a week'), 'once', m);
    if (p.dropin) put(p.dropin.lookup, g, p.dropin.label, 'once', p.dropin);
  }
  for (const c of CAT.CAMPS) for (const o of c.options || []) put(o.lookup, c.name, o.label, 'once', o);
  for (const k of CAT.LESSON_PACKAGES) put(k.lookup, 'Lesson packages', k.label, 'once', k);
  return out;
}
const ITEMS = build();
const BASE = Object.fromEntries(Object.values(ITEMS).map((x) => [x.lookup, x.refs[0].price]));   // the catalog's own prices, read once, before any change is laid over them
let SAVED = {};

const COURT = 'court:hour'; const COACH = 'coach:';
const COURT_BASE = (() => { const c = Object.values(CAT.COURTS || {})[0]; return c ? c.price : 20; })();
function applyLocal() {
  const o = SAVED[COURT]; const court = o && Number(o.price) > 0 ? Number(o.price) : COURT_BASE;
  for (const c of Object.values(CAT.COURTS || {})) c.price = court;
  try { const R = require('./schedule').RENT; R.hourCents = Math.round(court * 100); R.owner = !!(o && Number(o.price) > 0); } catch (e) { /* the rental module is not loaded in this job */ }
  const m = {}; for (const [k, v] of Object.entries(SAVED)) if (k.startsWith(COACH) && v && Number(v.price) > 0) m[k.slice(COACH.length)] = Number(v.price);
  try { require('./coachcal').setRates(m); } catch (e) { /* no privates in this job */ }
}
function apply(map) {
  SAVED = map && typeof map === 'object' ? map : {};
  applyLocal();
  for (const it of Object.values(ITEMS)) {
    const o = SAVED[it.lookup]; const v = o && Number(o.price) > 0 ? Number(o.price) : BASE[it.lookup];
    for (const ref of it.refs) ref.price = v;
  }
}
/* lay the saved changes over the catalog; called at the start of every request and every scheduled job */
async function load(db, force) {
  if (!force && Date.now() - loadedAt < TTL) return;
  let d = {}; try { const snap = await db.doc('settings/prices').get(); d = snap.exists ? (snap.data() || {}) : {}; } catch (e) { return; }   // unreadable: keep what is applied
  apply(d); loadedAt = Date.now();
}
function reset() { apply({}); loadedAt = 0; }   // tests

/* the two kinds that are the app's own numbers: the court hour and the coaches' hours */
function localItems() {
  const ch = (k) => { const o = SAVED[k]; return o && Number(o.price) > 0 ? { by: o.by || '', at: o.at || 0, was: o.was == null ? null : o.was } : null; };
  const court = Object.values(CAT.COURTS || {})[0];
  const out = [{ lookup: COURT, group: 'Courts', label: 'Court rental, everybody', per: 'an hour', price: court ? court.price : COURT_BASE, base: COURT_BASE, changed: ch(COURT) }];
  let rates = []; try { rates = require('./coachcal').rateList(); } catch (e) { rates = []; }
  for (const r of rates) if (!r.test) out.push({ lookup: COACH + r.key, group: 'Private lessons', label: r.name, per: 'an hour', price: r.usd, base: r.base, changed: ch(COACH + r.key) });
  return out;
}
async function changeLocal(db, who, lookup, price) {
  const it = localItems().find((x) => x.lookup === lookup); if (!it) throw S.err(400, 'price', 'This price cannot be changed from here.');
  if (price > 1000) throw S.err(400, 'price', 'An hour is at most $1,000 here.');
  const was = it.price; if (price === was) return { ok: true, same: true, lookup, price, was };
  const at = Date.now(); const by = (who && who.email) || '';
  await db.doc('settings/prices').set({ [lookup]: { price, was, by, at } }, { merge: true });
  try { await db.collection('priceChanges').add({ lookup, label: it.group + ' · ' + it.label, was, price, by, at }); } catch (e) { /* the log is not the change */ }
  await load(db, true);
  return { ok: true, lookup, label: it.group + ' · ' + it.label, price, was };
}

function list(today) {
  const coming = new Set(CAT.CAMPS.filter((c) => !today || !c.to || c.to >= today).flatMap((c) => (c.options || []).map((o) => o.lookup)));
  const campLookups = new Set(CAT.CAMPS.flatMap((c) => (c.options || []).map((o) => o.lookup)));
  return Object.values(ITEMS).filter((it) => !campLookups.has(it.lookup) || coming.has(it.lookup)).map((it) => {
    const o = SAVED[it.lookup];
    return { lookup: it.lookup, group: it.group, label: it.label, per: it.per, price: it.refs[0].price, base: BASE[it.lookup], changed: o && Number(o.price) > 0 ? { by: o.by || '', at: o.at || 0, was: o.was == null ? null : o.was } : null };
  }).concat(localItems());
}

const prodId = (p) => typeof p === 'string' ? p : p && p.id;
async function change(stripe, db, who, body) {
  const lookup = S.clean(body && body.lookup, 80); const it = ITEMS[lookup];
  const price = Math.round(Number(body && body.price) * 100) / 100;
  if (!(price >= 1) || price > 50000) throw S.err(400, 'price', 'Type the new price in dollars, from 1 to 50,000.');
  await load(db, true);
  if (lookup === COURT || lookup.startsWith(COACH)) return changeLocal(db, who, lookup, price);
  if (!it) throw S.err(400, 'price', 'This price cannot be changed from here.');
  const was = it.refs[0].price;
  if (price === was) return { ok: true, same: true, lookup, price, was };
  const old = (await S.resolvePrices(stripe, [lookup]))[lookup];
  if (!old || old.type !== 'one_time') throw S.err(409, 'price', 'In Stripe this is not a one-time price. Nothing was changed.');
  /* a second Save after the app could not store the first: Stripe already has this amount under the key, so no second price is made */
  const made = old.unit_amount === Math.round(price * 100) ? old : await stripe.prices.create({ currency: 'usd', unit_amount: Math.round(price * 100), product: prodId(old.product), lookup_key: lookup, transfer_lookup_key: true,
    ...(old.nickname ? { nickname: old.nickname } : {}), metadata: Object.assign({}, old.metadata || {}, { source: 'proworld-backend', replaces: old.id, changed_by: (who && who.email) || '' }) });
  S.forget(stripe);
  const at = Date.now(); const by = (who && who.email) || '';
  try { await db.doc('settings/prices').set({ [lookup]: { price, was, by, at, stripe: made.id } }, { merge: true }); }
  catch (e) { throw S.err(500, 'price', `Stripe now has the new price for ${it.label}, but the app could not save it, so this line is not sold until it is saved. Press Save again.`); }
  try { await db.collection('priceChanges').add({ lookup, label: it.group + ' · ' + it.label, was, price, by, at, stripe: made.id, replaced: made.id === old.id ? '' : old.id }); } catch (e) { /* the log is not the change */ }
  await load(db, true);
  return { ok: true, lookup, label: it.group + ' · ' + it.label, price, was };
}

module.exports = { load, list, change, reset, ITEMS };
