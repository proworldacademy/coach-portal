/* DATA HEALTH CHECK (F-123, F-124, F-125, F-129; Changelog row 465, Dec 21, 2026: "one pass over every record before Jan 1").
   One read of the roster that lists, for a person to fix, what looks wrong in the records the families are about to see:
     1. the same child twice: two active or away records whose names are the same child spelled two ways
     2. contacts: no parent on file, no phone, no e-mail, a staff address as the family's e-mail, brothers and sisters whose contact
        cards do not agree
     3. program and days: the group the coaches see against the program the family is enrolled in; no training days on file
     4. test records among the real ones, and small test charges left on a real child
   READ ONLY. It changes nothing, merges nothing and hides nothing: which record is the right one is a person's call. Owners, Admin
   and the front desk. No card data; a parent's phone and e-mail are shown only as "on file" or not, except a staff address. */
'use strict';
const S = require('./stripe');
const fold = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const digits = (v) => String(v || '').replace(/\D+/g, '').slice(-10);
const GROUPS = { as: 'Afterschool', ft: 'Full Time', u10: '10 & Under' };
const STAFF_MAIL = /@(proworldacademy|proworldtennis)\.com$/i;
const TESTY = /\b(test|tester|testing|marlowe|federer|demo)\b/i;

function lev(a, b) { if (a === b) return 0; if (Math.abs(a.length - b.length) > 2) return 3; const m = a.length, n = b.length; let prev = Array.from({ length: n + 1 }, (x, i) => i);
  for (let i = 1; i <= m; i++) { const cur = [i]; for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; } return prev[n]; }
/* two spellings of one word: the same, one letter apart, or one the start of the other (Alex / Alexander, Sha / Shah, Kam / Kamryn) */
const near = (a, b) => !!a && !!b && (a === b || (Math.min(a.length, b.length) >= 3 && (a.startsWith(b) || b.startsWith(a))) || (Math.min(a.length, b.length) >= 4 && lev(a, b) <= 1));
/* the same child: first names near each other and last names near each other (a middle name in one of them does not matter) */
function sameChild(a, b) {
  const x = fold(a).split(' ').filter(Boolean), y = fold(b).split(' ').filter(Boolean); if (x.length < 2 || y.length < 2) return x.join(' ') === y.join(' ') && x.length > 0;
  const la = x[x.length - 1], lb = y[y.length - 1]; const initial = (la.length === 1 && lb[0] === la) || (lb.length === 1 && la[0] === lb);   // "Noah T" and "Noah Tauma"
  return near(x[0], y[0]) && (near(la, lb) || (initial && x[0] === y[0]));
}
const groupOfProgram = (name) => { const n = fold(name); if (!n) return ''; if (/full time|full day|itf|pro team|u14|13 /.test(n)) return 'ft'; if (/afterschool|after school/.test(n)) return 'as'; if (/10 under|10 and under|u 10|u10|4 under|u8|u 8|tots|u4/.test(n)) return 'u10'; return ''; };

async function check(db, opts) {
  opts = opts || {}; const now = opts.now || Date.now();
  const all = (await db.collection('players').get()).docs.map((d) => Object.assign({ id: d.id }, d.data() || {}));
  const live = all.filter((p) => !p.status || p.status === 'active' || p.status === 'away');
  const cards = new Map(); for (let i = 0; i < live.length; i += 50) { const slice = live.slice(i, i + 50); const snaps = await Promise.all(slice.map((p) => db.doc(`players/${p.id}/private/contact`).get())); slice.forEach((p, k) => cards.set(p.id, snaps[k].exists ? (snaps[k].data() || {}) : null)); }
  const row = (p) => { const c = cards.get(p.id) || {}; const en = p.enroll || {};
    return { id: p.id, name: p.name || p.id, status: p.status || 'active', group: GROUPS[p.group] || p.group || '', program: require('./program').labelOf(p) || en.planLabel || '', days: Array.isArray(en.days) ? en.days.join(' ') : '', coach: p.coach || '', guardian: c.guardian || '', phone: !!digits(c.phone), email: !!String(c.email || '').trim(), source: p.source || '' }; };
  const testy = (p) => TESTY.test(p.name || '') || (p.enroll || {}).program === 'tester' || STAFF_MAIL.test(String((cards.get(p.id) || {}).email || '')) && TESTY.test(String((cards.get(p.id) || {}).email || ''));

  /* 1. the same child twice */
  const dup = []; const used = new Set();
  for (let i = 0; i < live.length; i++) { if (used.has(live[i].id)) continue; const set = [live[i]];
    for (let j = i + 1; j < live.length; j++) if (!used.has(live[j].id) && sameChild(live[i].name, live[j].name)) set.push(live[j]);
    if (set.length > 1) { set.forEach((p) => used.add(p.id)); const rows = set.map(row); const days = new Set(rows.map((r) => r.days).filter(Boolean)), gs = new Set(rows.map((r) => r.guardian).filter(Boolean).map(fold));
      dup.push({ names: rows.map((r) => r.name), records: rows, differ: [days.size > 1 ? 'days' : '', gs.size > 1 ? 'guardian' : '', new Set(rows.map((r) => r.group).filter(Boolean)).size > 1 ? 'group' : ''].filter(Boolean) }); } }

  /* 2. contacts */
  const contacts = []; const real = live.filter((p) => !testy(p));
  for (const p of real) { const c = cards.get(p.id); const why = [];
    if (!c) why.push('no contact card'); else { if (!String(c.guardian || '').trim()) why.push('no parent name'); if (!digits(c.phone)) why.push('no phone'); if (!String(c.email || '').trim()) why.push('no e-mail'); else if (STAFF_MAIL.test(String(c.email).trim())) why.push('a staff address is the family e-mail (' + String(c.email).trim().toLowerCase() + ')'); }
    if (why.length) contacts.push(Object.assign(row(p), { why })); }
  /* brothers and sisters: the same last name and something shared (a phone, an e-mail, a parent) but cards that do not agree */
  const fams = new Map(); real.forEach((p) => { const last = fold(p.name).split(' ').pop(); if (!last) return; if (!fams.has(last)) fams.set(last, []); fams.get(last).push(p); });
  const siblings = [];
  fams.forEach((list) => { if (list.length < 2 || list.length > 6) return; const cs = list.map((p) => cards.get(p.id) || {});
    const linked = cs.some((a, i) => cs.some((b, j) => j > i && ((digits(a.phone) && digits(a.phone) === digits(b.phone)) || (a.email && String(a.email).toLowerCase() === String(b.email || '').toLowerCase()) || (a.guardian && fold(a.guardian) === fold(b.guardian)))));
    const phones = new Set(cs.map((c) => digits(c.phone))), mails = new Set(cs.map((c) => String(c.email || '').trim().toLowerCase())), gs = new Set(cs.map((c) => fold(c.guardian)));
    const differ = [phones.size > 1 ? 'phone' : '', mails.size > 1 ? 'e-mail' : '', gs.size > 1 ? 'parent name' : ''].filter(Boolean);
    if (linked && differ.length) siblings.push({ names: list.map((p) => p.name), differ, records: list.map(row) }); });

  /* a person on the team who is also in the player list (F-137: a coach showed on a court as a player) */
  let team = []; try { team = (await db.collection('staff').get()).docs.map((d) => d.data() || {}).filter((r) => r.active === true && r.name).map((r) => String(r.name)); } catch (e) { team = []; }
  const staffAsPlayers = live.filter((p) => team.some((n) => sameChild(n, p.name))).map((p) => Object.assign(row(p), { why: ['the same name as ' + team.find((n) => sameChild(n, p.name)) + ' on the team'] }));
  /* one coach written several ways on the players' records (F-138: "Kamryn Taub" and "Kam Taub", "Tonio" and "Toño") */
  const spell = new Map(); live.forEach((p) => [p.coach, p.coach2, p.coach3].forEach((c) => { const n = String(c || '').trim(); if (!n) return; const k = fold(n).split(' ')[0]; if (!spell.has(k)) spell.set(k, new Map()); const forms = spell.get(k); forms.set(n, (forms.get(n) || 0) + 1); }));
  const keys = Array.from(spell.keys()); const coachNames = []; const done = new Set();
  keys.forEach((k) => { if (done.has(k)) return; const same = keys.filter((o) => o === k || near(o, k)); same.forEach((o) => done.add(o)); const forms = []; same.forEach((o) => spell.get(o).forEach((n, name) => forms.push({ name, players: n }))); if (forms.length > 1) coachNames.push({ forms: forms.sort((a, b) => b.players - a.players) }); });
  /* 3. program and days */
  const programs = [];
  for (const p of real.filter((x) => (x.status || 'active') === 'active')) { const en = p.enroll || {}; const eg = groupOfProgram(en.programName || en.programShort || en.planLabel || ''); const why = [];
    if (p.group && eg && p.group !== eg) why.push(`coaches see ${GROUPS[p.group] || p.group}, the family is in ${require('./program').labelOf(p)}`);
    const none = !en.programName && !en.programShort && !en.program && !en.planLabel;
    if (!p.group && !eg && none) why.push('no group and no program'); else if (p.group && none) why.push(`in the ${GROUPS[p.group] || p.group} group, no enrollment on file`);
    if ((en.programName || en.programShort) && !(Array.isArray(en.days) && en.days.length) && !(en.pbp && en.pbp.bySession)) why.push('enrolled, no training days on file');
    if (why.length) programs.push(Object.assign(row(p), { why })); }

  /* 4. test records among the real ones; small test charges on a real child */
  const tests = live.filter(testy).map(row);
  const charges = []; try { const liveIds = new Map(live.map((p) => [p.id, p]));
    (await db.collection('familyPrivates').get()).docs.forEach((d) => { const x = d.data() || {}; const p = liveIds.get(x.player); if (!p || testy(p) || x.status === 'canceled') return; const cents = Number((x.bill && x.bill.cents) || x.cents || 0); const state = (x.bill && x.bill.state) || '';
      if (cents > 0 && cents <= 500 && state !== 'paid') charges.push({ id: p.id, name: p.name, what: `Private with ${x.coachName || x.key || 'a coach'} · ${x.date || ''}`, usd: cents / 100, state: state || x.status || 'booked', ref: d.id }); }); } catch (e) { /* the list of privates could not be read */ }

  const counts = { records: all.length, live: live.length, active: live.filter((p) => (p.status || 'active') === 'active').length, duplicates: dup.length, contacts: contacts.length, siblings: siblings.length, programs: programs.length, tests: tests.length, charges: charges.length, staffAsPlayers: staffAsPlayers.length, coachNames: coachNames.length };
  return { at: now, counts, duplicates: dup, contacts, siblings, programs, tests, charges, staffAsPlayers, coachNames };
}

/* the same findings as one sheet (a .csv a person can open and tick off) */
function csv(r) {
  const q = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"'; const out = [['Check', 'Player', 'Record id', 'Status', 'Group (coaches)', 'Program (family)', 'Days', 'Coach', 'Parent', 'Phone on file', 'E-mail on file', 'What to look at']];
  const line = (kind, x, why) => out.push([kind, x.name, x.id, x.status || '', x.group || '', x.program || '', x.days || '', x.coach || '', x.guardian || '', x.phone ? 'yes' : 'no', x.email ? 'yes' : 'no', why]);
  r.duplicates.forEach((d) => d.records.forEach((x) => line('Same child twice', x, 'Same child as: ' + d.names.filter((n) => n !== x.name).join(', ') + (d.differ.length ? ' · they differ in ' + d.differ.join(', ') : ''))));
  r.contacts.forEach((x) => line('Contact', x, x.why.join(' · '))); r.siblings.forEach((s) => s.records.forEach((x) => line('Brothers and sisters', x, 'Cards differ in ' + s.differ.join(', ') + ' (' + s.names.join(', ') + ')')));
  r.programs.forEach((x) => line('Program and days', x, x.why.join(' · '))); (r.staffAsPlayers || []).forEach((x) => line('Team member in the player list', x, x.why.join(' · '))); r.tests.forEach((x) => line('Test record in the live list', x, 'Looks like a test record'));
  (r.coachNames || []).forEach((c) => out.push(['One coach written several ways', '', '', '', '', '', '', c.forms.map((f) => f.name + ' (' + f.players + ')').join(' / '), '', '', '', 'Pick one spelling']));
  r.charges.forEach((c) => out.push(['Small charge on a real child', c.name, c.id, '', '', '', '', '', '', '', '', `${c.what} · $${c.usd} · ${c.state}`]));
  return out.map((l) => l.map(q).join(',')).join('\r\n');
}
module.exports = { check, csv, sameChild, near, groupOfProgram };
