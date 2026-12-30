/* Stripe access for the billing engine: one client per secret, prices resolved by lookup key and checked against the
   published catalog before anything is sold, customers found by email (one Stripe customer = one family). */
'use strict';
const Stripe = require('stripe');
const CAT = require('./catalog');

const API_VERSION = '2025-04-30.basil';
let client = null, clientKey = null;
function stripeFor(secret) {
  if (!secret) throw new Error('STRIPE_SECRET_KEY is not set');
  if (!client || clientKey !== secret) { client = new Stripe(secret, { apiVersion: API_VERSION, maxNetworkRetries: 2, appInfo: { name: 'ProWorld backend', url: 'https://proworld-coach-portal.web.app/backend' } }); clientKey = secret; }
  return client;
}

/* ── prices by lookup key, verified against the catalog ── */
const caches = new WeakMap();                       // one cache per Stripe client (a sandbox key and a live key never share prices)
const TTL = 10 * 60 * 1000;
async function resolvePrices(stripe, lookups) {
  if (!caches.has(stripe)) caches.set(stripe, { at: 0, byLookup: {} });
  const cache = caches.get(stripe);
  const need = [...new Set(lookups)].filter(Boolean);
  const fresh = Date.now() - cache.at < TTL;
  const missing = need.filter((k) => !(fresh && cache.byLookup[k]));
  if (!fresh) cache.byLookup = {};
  for (let i = 0; i < missing.length; i += 10) {   // Stripe takes at most 10 lookup keys per query
    const chunk = missing.slice(i, i + 10);
    const res = await stripe.prices.list({ lookup_keys: chunk, active: true, limit: 100 });
    for (const p of res.data) cache.byLookup[p.lookup_key] = p;
  }
  cache.at = Date.now();
  const out = {};
  for (const k of need) { if (!cache.byLookup[k]) throw err(409, 'price_missing', `No active Stripe price with lookup key ${k}.`); out[k] = cache.byLookup[k]; }
  return out;
}
/* after a price change: this engine instance reads the prices again on the next sale */
/* the camps of the public catalog that can really be bought: a new camp shows only once Stripe has all its prices (owners' Sync catalog).
   Asked again at most once a minute while something is missing. Stripe not answering hides the new camp, never the rest. */
const ready = new Map(); let askedAt = 0;
async function sellableCamps(getStripe, cat, now) {
  now = now || Date.now(); const make = new Set(CAT.CAMPS.filter((c) => c.make).map((c) => c.id));
  const wait = cat.camps.filter((c) => make.has(c.id) && !ready.get(c.id));
  if (wait.length && now - askedAt > 60000) { askedAt = now;
    for (const c of wait) { try { await resolvePrices(getStripe(), CAT.CAMPS.find((x) => x.id === c.id).options.filter((o) => !o.legacy).map((o) => o.lookup)); ready.set(c.id, true); } catch (e) { /* not yet */ } } }
  return Object.assign({}, cat, { camps: cat.camps.filter((c) => !make.has(c.id) || ready.get(c.id)) });
}
function _campsReset() { ready.clear(); askedAt = 0; }   // tests
/* which plan a subscription's price is: its lookup key, or, for a price an owner has since replaced (the families already on it keep
   it: "whoever is already signed up gets grandfathered in", Antonio, Dec 22, 2026), the plan key written on it when it was replaced */
function planKey(price) { return (price && (price.lookup_key || (price.metadata && price.metadata.pw_plan))) || ''; }
function forget(stripe) { if (caches.has(stripe)) caches.set(stripe, { at: 0, byLookup: {} }); }
/* A one-time line from the catalog, with its live Stripe price, refused if the amounts disagree. */
async function oneTimeLine(stripe, lookup) {
  const lines = CAT.oneTimeLines();
  const line = lines[lookup];
  if (!line) throw err(400, 'unknown_item', `Unknown item ${lookup}.`);
  let price;
  if (line.byProduct) { const prod = await stripe.products.retrieve(line.product, { expand: ['default_price'] }); price = prod.default_price; }
  else price = (await resolvePrices(stripe, [lookup]))[lookup];
  /* an owner changed this price a moment ago and this instance still holds the old Stripe price: read it again once before refusing */
  if (!line.byProduct && price && price.unit_amount !== Math.round(line.price * 100)) { forget(stripe); price = (await resolvePrices(stripe, [lookup]))[lookup]; }
  if (!price || price.type !== 'one_time') throw err(409, 'price_type', `${lookup} is not a one-time price in Stripe.`);
  if (price.unit_amount !== Math.round(line.price * 100)) throw err(409, 'price_mismatch', `${lookup}: catalog says $${line.price}, Stripe says $${price.unit_amount / 100}. Not sold until they agree.`);
  return { line, price };
}
async function monthlyPlanPrice(stripe, programId, planId) {
  const prog = CAT.program(programId); const plan = CAT.plan(programId, planId);
  if (!prog || !plan) throw err(400, 'unknown_plan', 'Unknown program or plan.');
  let price = (await resolvePrices(stripe, [plan.lookup]))[plan.lookup];
  /* an owner changed this plan's price a moment ago and this instance still holds the old Stripe price: read it again once before refusing */
  if (price && price.unit_amount !== plan.monthly * 100) { forget(stripe); price = (await resolvePrices(stripe, [plan.lookup]))[plan.lookup]; }
  const cycle = CAT.cycleOf(plan);                   // monthly, or the plan's own cycle (the staff test renews every 3 days)
  if (price.type !== 'recurring' || !price.recurring || price.recurring.interval !== cycle.interval || (price.recurring.interval_count || 1) !== cycle.count) throw err(409, 'price_type', `${plan.lookup} is not ${cycle.monthly ? 'a monthly' : 'an every-' + cycle.count + '-' + cycle.interval} price in Stripe.`);
  if (price.unit_amount !== plan.monthly * 100) throw err(409, 'price_mismatch', `${plan.lookup}: catalog says $${plan.monthly}, Stripe says $${price.unit_amount / 100}. Not sold until they agree.`);
  if (typeof price.product === 'string' ? price.product !== prog.product : price.product.id !== prog.product) throw err(409, 'price_product', `${plan.lookup} belongs to another product in Stripe.`);
  return { prog, plan, price };
}

/* ── one customer per family, keyed by the parent's email ── */
async function findOrCreateCustomer(stripe, parent) {
  const email = String(parent.email || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw err(400, 'email', 'A valid parent email is required.');
  const found = await stripe.customers.list({ email, limit: 1 });
  const fields = { name: clean(parent.name, 100), phone: clean(parent.phone, 30) || undefined };
  if (found.data.length) {
    const c = found.data[0];
    const patch = {};
    if (!c.name && fields.name) patch.name = fields.name;
    if (!c.phone && fields.phone) patch.phone = fields.phone;
    return Object.keys(patch).length ? stripe.customers.update(c.id, patch) : c;
  }
  return stripe.customers.create({ email, name: fields.name, phone: fields.phone, metadata: { source: 'proworld-backend', created_by: parent.by || 'enroll' } });
}

/* ── the family's self-service portal (card, invoices, cancel at month end) ── */
const portalIds = new WeakMap();                    // per Stripe client, like the price cache
async function portalConfiguration(stripe) {
  if (portalIds.has(stripe)) return portalIds.get(stripe);
  const list = await stripe.billingPortal.configurations.list({ active: true, limit: 10 });
  const ours = list.data.find((c) => c.metadata && c.metadata.proworld === 'family') || list.data.find((c) => c.is_default) || list.data[0];
  if (ours) { portalIds.set(stripe, ours.id); return ours.id; }
  const made = await stripe.billingPortal.configurations.create({
    business_profile: { headline: 'ProWorld Academy — your account', privacy_policy_url: 'https://proworldacademy.com/privacy-policy', terms_of_service_url: 'https://proworld-coach-portal.web.app/enroll/agreement' },
    features: {
      customer_update: { enabled: true, allowed_updates: ['email', 'phone', 'address', 'name'] },
      invoice_history: { enabled: true },
      payment_method_update: { enabled: true },
      subscription_cancel: { enabled: true, mode: 'at_period_end', cancellation_reason: { enabled: true, options: ['too_expensive', 'missing_features', 'switched_service', 'unused', 'customer_service', 'too_complex', 'low_quality', 'other'] } },
      subscription_update: { enabled: false }
    },
    metadata: { proworld: 'family' }
  });
  portalIds.set(stripe, made.id); return made.id;
}
async function portalUrl(stripe, customerId, returnUrl) {
  const configuration = await portalConfiguration(stripe);
  const s = await stripe.billingPortal.sessions.create({ customer: customerId, configuration, return_url: returnUrl });
  return s.url;
}

/* ── helpers ── */
function clean(s, max) { return String(s == null ? '' : s).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max || 200); }
function err(status, code, message) { const e = new Error(message); e.status = status; e.code = code; return e; }
/* Subscription fields that moved between API versions (period end lives on the item since 2025). */
function periodEnd(sub) { const it = sub.items && sub.items.data && sub.items.data[0]; return (it && it.current_period_end) || sub.current_period_end || null; }
function invoiceSubscription(inv) { if (typeof inv.subscription === 'string') return inv.subscription; if (inv.subscription && inv.subscription.id) return inv.subscription.id; const p = inv.parent && inv.parent.subscription_details; return p ? (typeof p.subscription === 'string' ? p.subscription : p.subscription && p.subscription.id) : null; }
function customerId(x) { return typeof x === 'string' ? x : x && x.id ? x.id : null; }

/* the card on file of an e-mail: the customer's main card, or the one last saved; never an expired one */
async function cardOnFile(stripe, email) {
  const found = await stripe.customers.list({ email: String(email || '').trim().toLowerCase(), limit: 1 }); const c = found.data[0]; if (!c) return null;
  const def = customerId((c.invoice_settings || {}).default_payment_method) || '';
  const pms = (await stripe.paymentMethods.list({ customer: c.id, type: 'card', limit: 10 })).data || []; const now = new Date();
  const live = pms.filter((m) => m.card && (m.card.exp_year > now.getFullYear() || (m.card.exp_year === now.getFullYear() && m.card.exp_month >= now.getMonth() + 1)));
  const pm = live.find((m) => m.id === def) || live[0]; if (!pm) return null; const br = String(pm.card.brand || 'card');
  return { customer: c.id, pm: pm.id, brand: br === 'amex' ? 'Amex' : br.charAt(0).toUpperCase() + br.slice(1), last4: pm.card.last4 };
}
/* What a refused request may say. Our own refusals (they carry a status) are written for people and go out as they are. Stripe's own
   words name ids and parameters: Admin keeps them, a family or a visitor gets a plain line (Dec 29, 2026). The log always has the original. */
function publicError(e, path) {
  const own = !e.type || !!e.status; const staff = /^\/api\/admin\//.test(String(path || ''));
  if (own || staff) return { code: e.code || (e.type ? 'stripe' : 'error'), message: e.message };
  return { code: 'stripe', message: 'That did not go through. Please try again, or call the front desk at (561) 403-0008.' };
}
module.exports = { publicError, sellableCamps, _campsReset, forget, planKey, cardOnFile, stripeFor, resolvePrices, oneTimeLine, monthlyPlanPrice, findOrCreateCustomer, portalUrl, portalConfiguration, clean, err, periodEnd, invoiceSubscription, customerId, API_VERSION };
