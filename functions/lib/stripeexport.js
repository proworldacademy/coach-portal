/* THE STRIPE COPY IN THE BACKUP (owner, Dec 20, 2026; project page claude/backup-plan.md, point 4). Read only: nothing is created,
   changed or charged at Stripe from here.
     every night      stripe/catalog-<day>.json     products, prices, coupons, promotion codes (what is sold, and for how much)
     the 1st, and the first run   stripe/customers-<day>.json, stripe/subscriptions-<day>.json, stripe/invoices-<day>.json
   Cards are not in any of these: Stripe never hands a card number out. Kept: the newest 30 of each, plus the first of each month for a year
   (lib/backup.js prunes). The nightly Drive copy takes them to the owners' folder as Stripe/<file>. */
'use strict';
const B = require('./backup');
const CAP = 20000;
async function all(iter, cap) { const out = []; for await (const x of iter) { out.push(x); if (out.length >= (cap || CAP)) break; } return out; }
const write = (bucket, name, kind, rows, now) => bucket.file(name).save(JSON.stringify({ at: new Date(now).toISOString(), kind, count: rows.length, capped: rows.length >= CAP, rows }), { contentType: 'application/json', resumable: false });

async function run(stripe, deps) {
  const now = (deps && deps.now) || Date.now(); const day = new Date(now).toISOString().slice(0, 10);
  const bucket = (deps && deps.bucket) || new (require('@google-cloud/storage').Storage)().bucket(B.BUCKET);
  const out = { day, catalog: 0, full: false };
  const [products, prices, coupons, promos] = await Promise.all([all(stripe.products.list({ limit: 100 })), all(stripe.prices.list({ limit: 100 })), all(stripe.coupons.list({ limit: 100 })), all(stripe.promotionCodes.list({ limit: 100 }))]);
  const cat = products.map((x) => Object.assign({ object: 'product' }, x)).concat(prices, coupons, promos);
  await write(bucket, `stripe/catalog-${day}.json`, 'catalog: products, prices, coupons, promotion codes', cat, now); out.catalog = cat.length;
  /* the full copy: on the 1st of the month, when asked, or when there is none yet */
  let have = false; try { const [files] = await bucket.getFiles({ prefix: 'stripe/customers-' }); have = files.length > 0; } catch (e) { have = false; }
  if ((deps && deps.full) || day.slice(8) === '01' || !have) {
    const customers = await all(stripe.customers.list({ limit: 100 })); await write(bucket, `stripe/customers-${day}.json`, 'customers (no cards)', customers, now);
    const subs = await all(stripe.subscriptions.list({ status: 'all', limit: 100 })); await write(bucket, `stripe/subscriptions-${day}.json`, 'subscriptions, every status', subs, now);
    const invoices = await all(stripe.invoices.list({ limit: 100 })); await write(bucket, `stripe/invoices-${day}.json`, 'invoices', invoices, now);
    out.full = true; out.customers = customers.length; out.subscriptions = subs.length; out.invoices = invoices.length;
  }
  return out;
}
/* each kind is pruned by itself, so a month of nightly catalogs never pushes the monthly customer lists out */
function pruneList(names) { const kinds = {}; names.forEach((n) => { const k = (String(n).match(/^stripe\/([a-z]+)-/) || [])[1]; if (k) (kinds[k] = kinds[k] || []).push(n); }); return Object.values(kinds).reduce((a, list) => a.concat(B.toPrune(list, 30, 12)), []); }
async function prune(deps) { const bucket = (deps && deps.bucket) || new (require('@google-cloud/storage').Storage)().bucket(B.BUCKET); const [files] = await bucket.getFiles({ prefix: 'stripe/' }); const gone = pruneList(files.map((f) => f.name)); for (const n of gone) { try { await bucket.file(n).delete(); } catch (e) { /* next night */ } } return gone.length; }
module.exports = { run, prune, pruneList };
