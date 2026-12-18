/* The renewal list (R-022, Dec 18, 2026): what the next monthly charge will be, one line per plan, before it happens.
   Read-only: this changes nothing about when or whether a plan is charged. Every monthly plan still charges by itself on its date.
   Built from the plans Admin already reads (ADMIN.overview) and the families' open requests (familyRequests).
   state: 'charges' (will be charged), 'hold' (on hold: not charged), 'paused' (collection paused), 'ending' (ends, no next charge),
          'unpaid' (the last charge has not gone through). */
const usd = (c) => '$' + (Number.isInteger(c / 100) ? c / 100 : (c / 100).toFixed(2));

function stateOf(s) {
  if (s.cancelAtPeriodEnd || s.status === 'canceled') return 'ending';
  if (s.hold) return 'hold';
  if (s.paused) return 'paused';
  if (s.status === 'past_due' || s.status === 'unpaid' || s.status === 'incomplete') return 'unpaid';
  return 'charges';
}

/* subs: ADMIN.overview(...).subscriptions; requests: familyRequests docs; today: YYYY-MM-DD; opts.tests: include the test plans */
function list(subs, requests, today, opts) {
  opts = opts || {};
  const open = (requests || []).filter((r) => (r.state || 'open') === 'open' && ['pause', 'cancel', 'days', 'program'].includes(r.kind));
  const rows = (subs || []).filter((s) => s && s.status !== 'canceled' && s.status !== 'incomplete_expired' && (opts.tests || !s.test)).map((s) => {
    const state = stateOf(s); const email = String((s.customer && s.customer.email) || '').toLowerCase();
    const first = String(s.player || '').trim().split(/\s+/)[0].toLowerCase();
    const reqs = open.filter((r) => String(r.email || '').toLowerCase() === email && (!r.playerName || !first || String(r.playerName).trim().split(/\s+/)[0].toLowerCase() === first))
      .map((r) => ({ id: r.id || '', kind: r.kind, text: String(r.text || '').slice(0, 200), when: r.when || '', at: r.at || 0 }));
    const date = s.next && s.next.date ? s.next.date : ''; const cents = state === 'charges' && s.next && s.next.cents ? s.next.cents : 0;
    return { id: s.id, family: (s.customer && s.customer.name) || s.parent || '', email, player: s.player || '', program: s.program || '', plan: s.plan || '', date, cents, would: s.next && s.next.cents ? s.next.cents : 0, state, test: !!s.test, requests: reqs };
  }).sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999') || a.family.localeCompare(b.family) || a.player.localeCompare(b.player));
  const byDate = {}; rows.forEach((r) => { if (r.state === 'charges' && r.date) { const d = byDate[r.date] = byDate[r.date] || { date: r.date, count: 0, cents: 0 }; d.count++; d.cents += r.cents; } });
  const dates = Object.values(byDate).sort((a, b) => a.date.localeCompare(b.date));
  const n = (st) => rows.filter((r) => r.state === st).length;
  return { today, rows, dates, next: dates.find((d) => d.date >= today) || null,
    counts: { charges: n('charges'), hold: n('hold'), paused: n('paused'), ending: n('ending'), unpaid: n('unpaid'), withRequest: rows.filter((r) => r.requests.length).length },
    total: rows.reduce((t, r) => t + r.cents, 0), totalText: usd(rows.reduce((t, r) => t + r.cents, 0)) };
}
module.exports = { list, stateOf };
