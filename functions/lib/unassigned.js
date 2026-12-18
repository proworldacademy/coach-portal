'use strict';
/* R-025 (Plan, Section 1): a new player who still has no coach 48 hours after they were added is said to Admin, and stands out
   on the Coach Board's Unassigned list. One message a day at most, in the morning, naming the players; each player is named once.
   "New" means added in the last 30 days, so the first run does not list every old record without a coach.
   Read from the roster; writes only its own marks (coachless/<playerId>). No contact details. */
const CAL = require('./calendar');
const CC = require('./coachcal');

const HOURS = 48; const NEW_DAYS = 30; const AT_HOUR = 9;   // 9:00 AM Eastern
const H = 3600 * 1000;

/* pure: who is due. players: roster records ({id,name,coach,group,createdAt,status}); told: Set of ids already said. */
function due(players, told, now) {
  return (players || []).filter((p) => p && (!p.status || p.status === 'active') && !String(p.coach || '').trim() && Number(p.createdAt) > 0
    && now - Number(p.createdAt) >= HOURS * H && now - Number(p.createdAt) <= NEW_DAYS * 24 * H && !(told && told.has(p.id)))
    .sort((a, b) => Number(a.createdAt) - Number(b.createdAt));
}

async function sweep(db, now, deps) {
  const t = CC.nowET(now); const out = { date: t.date, players: [], sent: false };
  if (t.h < AT_HOUR) return out;
  const dayRef = db.doc('coachless/_day_' + t.date); if ((await dayRef.get()).exists) return out;
  let told = new Set(); try { told = new Set((await db.collection('coachless').get()).docs.map((d) => d.id)); } catch (e) { told = new Set(); }
  let players = []; try { players = (await db.collection('players').get()).docs.map((d) => Object.assign({ id: d.id }, d.data() || {})); } catch (e) { players = []; }   // once a day: read fresh, not from the few-minutes roster cache
  const list = due(players, told, now || Date.now());
  await dayRef.set({ date: t.date, n: list.length, at: now || Date.now() });
  if (!list.length) return out;
  for (const p of list) await db.doc('coachless/' + p.id).set({ player: p.id, name: p.name || '', group: (p.enroll && p.enroll.program) || p.group || '', addedAt: Number(p.createdAt), toldAt: now || Date.now() });
  out.players = list.map((p) => ({ id: p.id, name: p.name || '', group: (p.enroll && p.enroll.program) || p.group || '' }));
  try { if (deps && deps.tellDesk) { await deps.tellDesk(out.players.map((p) => p.name + (p.group ? ' · ' + p.group : ''))); out.sent = true; } } catch (e) { /* the Coach Board still shows them */ }
  return out;
}

module.exports = { due, sweep, HOURS, NEW_DAYS, AT_HOUR };
