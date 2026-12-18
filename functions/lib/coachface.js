'use strict';
/* R-049 / R-053 (Dec 18, 2026): the coach's own photo on the child's card and in Book a private. A coach sets the photo on their
   own profile (teamState/profiles, lib/team.js); the family's page asks for the faces of the coaches it shows, by first name, the
   way it already names them. Two active coaches with the same first name get no face: a wrong one is worse than initials. */
const fold = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
const first = (s) => String(s || '').trim().split(/\s+/)[0] || '';
async function faces(db, names) {
  const want = new Set((Array.isArray(names) ? names : []).slice(0, 12).map((n) => fold(first(n))).filter(Boolean)); const out = {};
  if (!want.size) return { faces: out };
  let staff = []; try { staff = (await db.collection('staff').where('active', '==', true).get()).docs.map((d) => ({ email: String(d.id).toLowerCase(), key: fold(first((d.data() || {}).name)) })); } catch (e) { staff = []; }
  let prof = {}; try { const s = await db.doc('teamState/profiles').get(); prof = (s.exists && (s.data() || {}).p) || {}; } catch (e) { prof = {}; }
  for (const k of want) { const hit = staff.filter((x) => x.key === k); if (hit.length !== 1) continue; const ph = String((prof[hit[0].email] || {}).photo || ''); if (/^data:image\/jpeg;base64,/.test(ph)) out[k] = ph; }
  return { faces: out };
}
module.exports = { faces };
