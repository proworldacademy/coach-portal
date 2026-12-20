/* Books, "Top renters" (F-115 note, Dec 20, 2026): the court rentals families book and pay in the app live in `rentals`
   (lib/schedule.js, Parents and Payments). Books only counted the bookings the front desk types on the court grid, so it said
   "No court rentals yet" while $20 rentals were being paid. This reads the app's rentals, read only, grouped by who rented. */
'use strict';
async function top(db) {
  let docs = []; try { docs = (await db.collection('rentals').get()).docs; } catch (e) { docs = []; }
  const by = {}; let n = 0, cents = 0;
  for (const d of docs) { const x = d.data() || {}; if (x.status !== 'confirmed') continue;   // paid, or free for an academy family; never a pending or canceled one
    const name = String(x.name || x.email || 'Unknown').slice(0, 80); const r = by[name] || (by[name] = { name, n: 0, hours: 0, cents: 0 });
    r.n++; r.hours += (Number(x.dur) || 60) / 60; r.cents += Number(x.price) || 0; n++; cents += Number(x.price) || 0; }
  return { count: n, cents, renters: Object.values(by).sort((a, b) => b.cents - a.cents || b.n - a.n).slice(0, 50) };
}
module.exports = { top };
