'use strict';
/* R-024 (Plan, Section 1): "Every player has exactly one assigned coach, plus group and level, shown to the family and the coach."

   One place that says what a player's placement is, for every page: the Coach Portal and Admin show it, and the client app can
   show the same words (functions/lib/family.js may call `of(player)`; nothing here is private).

     assigned coach  players/<id>.coach     the ONE coach who owns the player (coach2 / coach3 only help; they are not the owner)
     group           players/<id>.group     ft · as · u10 · tour · camp
     level           players/<id>.tier      10 & Under: the ball (Red, Orange, Green, Yellow); every other group: A, B or C

   `of` gives the words; `gaps` lists the active players whose placement is not complete, for Admin's exceptions screen. */
const ROSTER = require('./roster');

const BALLS = ['Red', 'Orange', 'Green', 'Yellow'];
const LETTERS = ['A', 'B', 'C'];
const NEEDS_COACH = ['ft', 'as', 'u10', 'tour'];     // campers come for a week: no assigned coach
const NEEDS_LEVEL = ['ft', 'as', 'u10'];
const str = (v) => String(v == null ? '' : v).trim();
const first = (v) => str(v).split(/\s+/)[0] || '';

function levelsOf(group) { return group === 'u10' ? BALLS.slice() : LETTERS.slice(); }
/* the level in words a family can read: "Orange ball", "Level B". An old A/B/C left on a 10 & Under says nothing until a ball is picked. */
function levelLabel(group, tier) {
  const t = str(tier); if (!t) return '';
  if (BALLS.includes(t)) return t + ' ball';
  if (group === 'u10') return '';
  return 'Level ' + t;
}
function of(p) {
  p = p || {}; const group = str(p.group); const coach = str(p.coach); const label = levelLabel(group, p.tier);
  const missing = [];
  if (NEEDS_COACH.includes(group) && !coach) missing.push('coach');
  if (!group) missing.push('group');
  if (NEEDS_LEVEL.includes(group) && !label) missing.push('level');
  return { coach, coachFirst: first(coach), helpers: [p.coach2, p.coach3].map(first).filter(Boolean), group, groupLabel: ROSTER.GROUP_LABEL[group] || '', level: label ? str(p.tier) : '', levelLabel: label, complete: missing.length === 0, missing };
}
/* players: roster records with id. Active players only (not away, finished or a try-out). */
function gaps(players) {
  const out = []; let active = 0;
  for (const p of players || []) {
    if (!p || (p.status && p.status !== 'active')) continue; active++;
    const x = of(p); if (x.complete) continue;
    out.push({ id: p.id, name: p.name || '', groupLabel: x.groupLabel, coach: x.coachFirst, level: x.levelLabel, missing: x.missing });
  }
  out.sort((a, b) => b.missing.length - a.missing.length || a.name.localeCompare(b.name));
  const n = (k) => out.filter((r) => r.missing.includes(k)).length;
  return { active, complete: active - out.length, noCoach: n('coach'), noGroup: n('group'), noLevel: n('level'), players: out };
}
module.exports = { of, gaps, levelLabel, levelsOf, BALLS, LETTERS };
