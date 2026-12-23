/* ProWorld catalog as the billing engine sells it — the same lines as Play by Point and the Stripe catalog
   (live account acct_1Q8S5FAtFF62lExQ, sandbox acct_1URzipARHrKgYyZL: same product ids, prices matched by lookup key).
   Prices here are the published dollars and are checked against Stripe at runtime (a mismatch refuses the sale rather than mis-charging). */
'use strict';

const PROGRAMS = [
  { id: 'fulltime', name: 'Full Time Program | Fall 2026', short: 'Full Time', product: 'prod_VSwdkFe4BriwDa', firstMonth: 'pw_firstmonth_fulltime', qbo: 'Full Time', sport: 'Tennis + Fitness + Mental training', ages: 'Ages 13 and over', time: '7:45 AM–7:00 PM',
    days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], blurb: 'The complete four-pillar system, every day: technical training, athletic fitness, mental performance and individual player assessments.',
    /* Full-Time Academy 2027 (in force Nov 23, 2026). What the two assistants say. */
    say: 'Full-Time Academy (tennis, ages 13 and over; Mon Tue Wed Thu Fri; one coach and a coaching unit of two to four players at the same level; tennis, fitness, mental training and competition on one campus): Half Day $725 a week, $2,450 a month (2 hours of tennis and 1 hour of fitness a day, mornings, 1 tournament entry a month); Full Day $1,095 a week, $3,650 a month (4 hours of tennis and 1 to 1.5 hours of fitness a day, mornings and afternoons, video analysis, 2 tournament entries a month); Full Day + Privates $1,345 a week, $4,600 a month (Full Day plus 8 private lessons a month, 2 tournament entries a month); flex sessions for local players without a plan, when there is space: tennis $150, fitness $50, up to 10 tennis sessions a month; every plan is built from an individual assessment of the player, redone every 3 months, and the coach sends the family an update every week',
    /* The 2027 plans are what a new family enrolls in (prices made in Stripe on Dec 16, 2026). CORE and INTENSIVE stay here as `legacy`
       so a plan already on them is still recognised (admin, renewals, break credits); the enrollment page does not offer them here.
       They are sold under ITF Pro, the next program. */
    plans: [
      { id: 'halfday', label: 'Half Day', sub: 'Monthly · 2 hours tennis + 1 hour fitness a day, mornings', days: 5, monthly: 2450, lookup: 'fulltime_2027_halfday_monthly' },
      { id: 'fullday', label: 'Full Day', sub: 'Monthly · 4 hours tennis + fitness a day, mornings and afternoons', days: 5, monthly: 3650, lookup: 'fulltime_2027_fullday_monthly' },
      { id: 'fulldayprivates', label: 'Full Day + Privates', sub: 'Monthly · Full Day plus 8 private lessons a month', days: 5, monthly: 4600, lookup: 'fulltime_2027_fulldayprivates_monthly' },
      { id: 'three', label: '3 Sessions a Week', sub: 'Monthly · three half-day sessions a week, on the days you pick', days: 3, monthly: 1650, lookup: 'fulltime_2027_3sessions_monthly' },   // F-106 (owners, Dec 17, 2026)
      { id: 'core', label: 'CORE Program (Half Day – 5 Days/week)', sub: 'Monthly · half day, 5 days a week', days: 5, monthly: 2950, lookup: 'fulltime_fall26_core_monthly', legacy: true },
      { id: 'intensive', label: 'INTENSIVE Program 9 (Full Day)', sub: 'Monthly · full day, 5 days a week', days: 5, monthly: 3950, lookup: 'fulltime_fall26_intensive_monthly', legacy: true }],
    weekly: [
      { id: 'halfday_w', label: 'Half Day | Weekly', price: 725, lookup: 'fulltime_fall26_core_weekly' },   // the same $725 as before, so the same Stripe price
      { id: 'fullday_w', label: 'Full Day | Weekly', price: 1095, lookup: 'fulltime_2027_fullday_weekly' },
      { id: 'fulldayprivates_w', label: 'Full Day + Privates | Weekly', price: 1345, lookup: 'fulltime_2027_fulldayprivates_weekly' }],
    packs: [{ id: 'flex10', sessions: 10, label: '10 FLEX Sessions | Tennis Only', price: 1350, lookup: 'fulltime_2027_flex10' }],   // owners, Dec 16: $1,350, as in Play by Point 2027
    dropin: { label: 'Flex session (Tennis)', price: 150, lookup: 'fulltime_2027_flex_tennis' } },
  /* ITF Pro (owner, Dec 16, 2026: "the ITF Pro price is just the full-time price… the old full-time price, copy-paste that one for now").
     The Fall 2026 Full Time lines under their own program: the same Stripe product and the same prices, so nothing new exists in Stripe.
     `alias` tells the catalog sync that the product and its start-month product belong to Full Time. A line both programs sell (the $725 week, the
     10-pack) is one price in Stripe: it is filed under Full Time, the first of the two, and a purchase reads "Full Time" on the receipt. */
  /* Public again (Antonio, Dec 17, 2026, 1:35 PM: "the same prices as the full time. Those anybody can access, that's public."): ITF Pro is on the public list at the Full Time prices. It was hidden that morning until the price was confirmed (R-088, Q37). */
  { id: 'itf', alias: 'fulltime', name: 'ITF Pro', short: 'ITF Pro', product: 'prod_VSwdkFe4BriwDa', firstMonth: 'pw_firstmonth_fulltime', qbo: 'Full Time', sport: 'Tennis + Fitness + Mental training', ages: 'Ages 13 and over', time: '7:45 AM–7:00 PM',
    days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], blurb: 'For players on the ITF and pro pathway: the full four-pillar day, built around the tournament calendar.',
    /* Owners, Dec 16, 2026 (evening): ITF Pro sells exactly what the website and Play by Point show, the same three
       plans and the same Stripe prices as Full Time. The $2,950 and $3,950 plans, the $1,100 week, the $995 pack and
       the $115 session are no longer offered; they stay here as `legacy` so what was already bought is still read. */
    plans: [
      { id: 'halfday', label: 'Half Day', sub: 'Monthly · 2 hours tennis + 1 hour fitness a day, mornings', days: 5, monthly: 2450, lookup: 'fulltime_2027_halfday_monthly' },
      { id: 'fullday', label: 'Full Day', sub: 'Monthly · 4 hours tennis + fitness a day, mornings and afternoons', days: 5, monthly: 3650, lookup: 'fulltime_2027_fullday_monthly' },
      { id: 'fulldayprivates', label: 'Full Day + Privates', sub: 'Monthly · Full Day plus 8 private lessons a month', days: 5, monthly: 4600, lookup: 'fulltime_2027_fulldayprivates_monthly' },
      { id: 'core', label: 'Half Day (5 days a week)', sub: 'Monthly · half day, 5 days a week', days: 5, monthly: 2950, lookup: 'fulltime_fall26_core_monthly', legacy: true },
      { id: 'intensive', label: 'Full Day (5 days a week)', sub: 'Monthly · full day, 5 days a week', days: 5, monthly: 3950, lookup: 'fulltime_fall26_intensive_monthly', legacy: true }],
    weekly: [
      { id: 'halfday_w', label: 'Half Day | Weekly', price: 725, lookup: 'fulltime_fall26_core_weekly' },
      { id: 'fullday_w', label: 'Full Day | Weekly', price: 1095, lookup: 'fulltime_2027_fullday_weekly' },
      { id: 'fulldayprivates_w', label: 'Full Day + Privates | Weekly', price: 1345, lookup: 'fulltime_2027_fulldayprivates_weekly' },
      { id: 'intensive_w', label: 'Full Day | Weekly (Fall 2026)', price: 1100, lookup: 'fulltime_fall26_intensive_weekly', legacy: true }],
    packs: [{ id: 'flex10', sessions: 10, label: '10 FLEX Sessions | Tennis Only', price: 1350, lookup: 'fulltime_2027_flex10' },
      { id: 'flex10_fall26', sessions: 10, label: '10 FLEX Sessions | Tennis Only (Fall 2026)', price: 995, lookup: 'fulltime_fall26_flex10', legacy: true }],
    dropin: { label: 'Flex session (Tennis)', price: 150, lookup: 'fulltime_2027_flex_tennis' },
    oldDropins: [{ label: 'Drop in (Tennis Only) (Fall 2026)', price: 115, lookup: 'fulltime_fall26_dropin' }] },
  { id: 'afterschool', name: 'Afterschool | Fall 2026', short: 'Afterschool', product: 'prod_VSweKxrlHVGGqf', firstMonth: 'pw_firstmonth_afterschool', qbo: 'Afterschool', sport: 'Tennis + Fitness', ages: 'Ages 10–18', time: '4:00–7:00 PM',
    days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], blurb: 'Three hours a day: technical training, athletic fitness and match play.',
    plans: [
      { id: '2', label: '2 Days per week', days: 2, monthly: 695, lookup: 'afterschool_fall26_2d_monthly' },
      { id: '3', label: '3 Days per week', days: 3, monthly: 980, lookup: 'afterschool_fall26_3d_monthly' },
      { id: '5', label: '5 Days per week', days: 5, monthly: 1500, lookup: 'afterschool_fall26_5d_monthly' }],
    weekly: null,
    packs: [{ id: 'flex10', sessions: 10, label: '10 FLEX Sessions | Tennis Only', price: 1095, lookup: 'afterschool_2027_flex10' },
      { id: 'flex10_fall26', sessions: 10, label: '10 FLEX Sessions | Tennis Only (Fall 2026)', price: 995, lookup: 'afterschool_fall26_flex10', legacy: true }],   // not sold any more; kept so packs already bought are still read   // owners, Dec 16: $1,095 (website and Play by Point 2027); the single session stays $115
    dropin: { label: 'Drop in (Tennis Only)', price: 125, lookup: 'afterschool_2027_dropin' },          // F-108 (owners, Dec 17, 2026): $125
    oldDropins: [{ label: 'Drop in (Tennis Only) (Fall 2026)', price: 115, lookup: 'afterschool_fall26_dropin' }] },
  { id: 'u10adv', name: '10 & Under Advanced | Fall 2026', short: '10U Advanced', product: 'prod_VSwfSjJ9qNDzc9', firstMonth: 'pw_firstmonth_u10adv', qbo: 'U10', sport: 'Tennis', ages: '10 & under', time: '4:00–6:15 PM',
    days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], blurb: 'The competitive 10 & under group: orange and green ball, match play every week.',
    plans: [
      { id: '2', label: '2 Days per Week', days: 2, monthly: 525, lookup: 'u10adv_fall26_2d_monthly' },
      { id: '3', label: '3 Days per Week', days: 3, monthly: 745, lookup: 'u10adv_fall26_3d_monthly' },
      { id: '5', label: '5 Days per Week', days: 5, monthly: 1125, lookup: 'u10adv_fall26_5d_monthly' }],
    weekly: null, packs: null, dropin: { label: '1 Session', price: 85, lookup: 'u10_2027_dropin' },          // F-104 (owners, Dec 17, 2026): U10 single session $85
    oldDropins: [{ label: '1 Session (Fall 2026)', price: 75, lookup: 'u10adv_fall26_dropin' }] },
  { id: 'u10path', name: '10 & Under Pathway | Fall 2026', short: '10U Pathway', product: 'prod_VSwfrBU79qetLs', firstMonth: 'pw_firstmonth_u10path', qbo: 'U8', sport: 'Tennis', ages: '10 & under', time: '4:30–6:00 PM',
    days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], blurb: 'Red, orange and green ball. The ProWorld way into the game.',
    plans: [
      { id: '2', label: '2 Days per Week', days: 2, monthly: 375, lookup: 'u10path_fall26_2d_monthly' },
      { id: '3', label: '3 Days per Week', days: 3, monthly: 510, lookup: 'u10path_fall26_3d_monthly' },
      { id: '5', label: '5 Days per Week', days: 5, monthly: 750, lookup: 'u10path_fall26_5d_monthly' }],
    weekly: null, packs: null, dropin: { label: '1 Session', price: 60, lookup: 'u10path_fall26_dropin' } },
  { id: 'tots', name: 'U4 | Fall 2026', aka: ['4 & Under | Fall 2026'], short: 'U4', product: 'prod_VSwgYEOleDHEs3', firstMonth: 'pw_firstmonth_tots', qbo: 'U4', sport: 'Tennis', ages: 'Ages 2–4', time: '4:30–5:15 PM',
    days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], blurb: 'ProWorld U4: first racquet, first rallies.',
    plans: [
      { id: '2', label: '2 Days per Week', days: 2, monthly: 250, lookup: 'tots_fall26_2d_monthly' },
      { id: '3', label: '3 Days per Week', days: 3, monthly: 330, lookup: 'tots_fall26_3d_monthly' }],
    weekly: null, packs: null, dropin: { label: '1 Session', price: 40, lookup: 'tots_fall26_dropin' } },
  { id: 'fitness', name: 'Fitness | Fall 2026', short: 'Fitness', product: 'prod_VSwgIlb17cIxza', qbo: 'Fitness', sport: 'Fitness', ages: 'All ages', time: 'By session',
    days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], blurb: 'Athletic fitness with the strength coaches. Sold by the session.',
    plans: [], weekly: null,
    packs: [
      { id: 'fit1', sessions: 1, label: '1 Session', price: 50, lookup: 'fitness_fall26_1' },
      { id: 'fit5', sessions: 5, label: '5 Sessions', price: 240, lookup: 'fitness_fall26_5' },
      { id: 'fit10', sessions: 10, label: '10 Sessions', price: 425, lookup: 'fitness_fall26_10' }],
    dropin: { label: '1 Session', price: 50, lookup: 'fitness_fall26_1' } },
  { id: 'soccer', name: 'Soccer | Fall 2026 (5 - 12yrs)', short: 'Soccer', product: 'prod_VSwhdbxWJc3MMh', firstMonth: 'pw_firstmonth_soccer', qbo: 'Soccer', sport: 'Soccer', ages: 'Ages 5–12', time: 'Tue/Thu 5:00–6:30 PM · Sat 9:00–10:30 AM',
    days: ['Tue', 'Thu', 'Sat'], blurb: 'Small-sided training on the turf, 60 minutes of soccer plus 30 of athletic fitness. Technique, speed, decisions. The first session is free.',
    plans: [
      { id: '4', label: '4 Sessions / month', sub: 'Monthly · 1 session a week', days: 1, monthly: 175, lookup: 'soccer_fall26_4_monthly' },
      { id: '8', label: '8 Sessions / month', sub: 'Monthly · 2 sessions a week', days: 2, monthly: 320, lookup: 'soccer_fall26_8_monthly' },
      { id: '12', label: '12 Sessions / month', sub: 'Monthly · 3 sessions a week', days: 3, monthly: 420, lookup: 'soccer_fall26_12_monthly' }],
    weekly: null, packs: null, dropin: { label: 'DROP IN', price: 50, lookup: 'soccer_fall26_dropin' }, trial: { label: 'FREE Trial Session', price: 0, lookup: 'soccer_fall26_trial' } },
  /* The academy's own test of the whole flow with a real card: hidden from the public list (reached only through /enroll?p=tester),
     a real $3 charge that renews every 3 days instead of on the 1st (`every`), no start-month maths, no break credits. */
  { id: 'tester', name: 'Tester Program — staff test', short: 'Tester', product: 'pw_tester_program', qbo: 'Test', sport: 'Staff test', ages: 'Staff only', time: '4:00–5:00 PM', hidden: true,
    days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], blurb: 'Not a real program: the academy tests enrollment, renewals, receipts and texts here with a real card. $3 every 3 days until cancelled.',
    /* 'mo' (Dec 16, 2026, plan row R-037): a $1 plan that behaves exactly like a real monthly plan: charged on the 1st, first month prorated
       for a late start, break credits, the real late-fee dates (with a $1 fee). It is how the monthly chain is tested without a real price. */
    plans: [{ id: '3d', label: 'Every 3 days', sub: 'Renews every 3 days · staff test', days: 5, monthly: 3, every: { interval: 'day', count: 3 }, lookup: 'tester_3day' },
      { id: 'mo', label: 'Tester Monthly', sub: 'Charged on the 1st · staff test', days: 5, monthly: 1, lookup: 'tester_monthly' },
      /* 'mo2' and 'mo3' (owners, Dec 18, 2026): two monthly plans told apart by the number of days, $1 and $2, so a family's own change
         of training days (R-059, lib/daychange.js) can be tried on live Stripe under the $20 test cap, price swap included */
      { id: 'mo2', label: 'Tester 2 days', sub: '2 days a week · charged on the 1st · staff test', days: 2, monthly: 1, lookup: 'tester_2d_monthly' },
      { id: 'mo3', label: 'Tester 3 days', sub: '3 days a week · charged on the 1st · staff test', days: 3, monthly: 2, lookup: 'tester_3d_monthly' }],
    /* a $1 package of 4 sessions (owners, Dec 17, 2026): how the package rules (sessions left, late removal, the notices at 2 and 0) are tested without a real price */
    weekly: null, packs: [{ id: 't4', sessions: 4, label: 'Tester 4 sessions', price: 1, lookup: 'tester_pack4' }], dropin: null }
];

const CAMPS = [
  { id: 'tg13', from: '2026-11-23', to: '2026-11-27', name: '13+ | Thanksgiving Camp 2026', product: 'prod_VSwh6EJ8SieFMo', dates: 'Nov 23–27 · no camp Thu Nov 26', ages: 'Ages 13+', blurb: 'Half day 9–12, full day 9–3: athletic development, tennis, match analysis.',
    options: [
      { id: 'half', label: 'HALF DAY – DROP IN', price: 175, lookup: 'tg26_13plus_half_dropin' }, { id: 'full', label: 'FULL DAY', price: 275, lookup: 'tg26_13plus_full_dropin' },
      { id: 'half3', label: '3 HALF DAYS', price: 450, lookup: 'tg26_13plus_half3' }, { id: 'half4', label: '4 HALF DAYS', price: 550, lookup: 'tg26_13plus_half4' },
      { id: 'full3', label: '3 FULL DAYS', price: 715, lookup: 'tg26_13plus_full3' }, { id: 'full4', label: '4 FULL DAYS', price: 895, lookup: 'tg26_13plus_full4' }] },
  { id: 'tgu13', from: '2026-11-23', to: '2026-11-27', name: 'U-13 | Thanksgiving Camp 2026', product: 'prod_VSwi9IRjxaAEH7', dates: 'Nov 23–27 · no camp Thu Nov 26', ages: 'Ages 10–12', blurb: 'Half day 9–12, full day 9–3.',
    options: [
      { id: 'half', label: 'HALF DAY – DROP IN', price: 150, lookup: 'tg26_u13_half_dropin' }, { id: 'full', label: 'FULL DAY', price: 250, lookup: 'tg26_u13_full_dropin' },
      { id: 'half3', label: '3 HALF DAYS', price: 350, lookup: 'tg26_u13_half3' }, { id: 'half4', label: '4 HALF DAYS', price: 400, lookup: 'tg26_u13_half4' },
      { id: 'full3', label: '3 FULL DAYS', price: 650, lookup: 'tg26_u13_full3' }, { id: 'full4', label: '4 FULL DAYS', price: 795, lookup: 'tg26_u13_full4' }] },
  { id: 'tgu10', from: '2026-11-23', to: '2026-11-28', name: 'U-10 | Thanksgiving Camp 2026', product: 'prod_VSwjnorEwHU1r8', dates: 'Nov 23–27', ages: '10 & under', blurb: 'Half days, full days and a Saturday drop-in.',
    options: [
      { id: 'half', label: 'HALF DAY – DROP IN', price: 125, lookup: 'tg26_u10_half_dropin' }, { id: 'half3', label: '3 HALF DAYS', price: 255, lookup: 'tg26_u10_half3' }, { id: 'half4', label: '4 HALF DAYS', price: 340, lookup: 'tg26_u10_half4' },
      { id: 'full', label: 'FULL DAY – DROP IN', price: 175, lookup: 'tg26_u10_full_dropin' }, { id: 'full3', label: '3 FULL DAYS', price: 450, lookup: 'tg26_u10_full3' }, { id: 'full4', label: '4 FULL DAYS', price: 575, lookup: 'tg26_u10_full4' },
      { id: 'sat', label: 'SATURDAY DROP IN', price: 60, lookup: 'tg26_u10_saturday_dropin' }] },
  /* A CAMP IS SOLD BY THE DAY OR BY THE WEEK (Antonio, Dec 22, 2026: "There shouldn't be any packages for camps. Camps are just by day or
     by week. Packages are just for the academy."). `by: 'day'`: the family picks the days and pays each. `by: 'week'`: it picks the weeks.
     The old '3 HALF DAYS' lines are `legacy`: off sale, kept so that what was already bought is still read. */
  /* Winter 2026 — Dec 21–31, Mon–Thu; closed Fri Dec 25 and Fri Jan 1; Thu Dec 24 and Thu Dec 31 are half days only. WEEKLY = one Mon–Thu week. */
  { id: 'wi13', from: '2026-12-21', to: '2026-12-31', weekdays: [1, 2, 3, 4], closed: ['2026-12-25'], halfOnly: ['2026-12-24', '2026-12-31'], name: '13+ | Winter Camp 2026', product: 'prod_VUkyUXYiRwnVcY', dates: 'Dec 21–31 · Mon–Thu · closed Dec 25 · Dec 24 and Dec 31 are half days only', ages: 'Ages 13–25', blurb: 'Half day: morning tennis + fitness. Full day adds 2–4 PM tennis (Mon–Wed). Dec 24 and 31 half days only.',
    options: [
      { id: 'half', label: 'HALF DAY – DROP IN', price: 175, lookup: 'wi26_13plus_half_dropin', by: 'day' }, { id: 'full', label: 'FULL DAY', price: 275, lookup: 'wi26_13plus_full_dropin', by: 'day', full: true },
      { id: 'half3', label: '3 HALF DAYS', price: 450, lookup: 'wi26_13plus_half3', legacy: true }, { id: 'half4', label: '4 HALF DAYS', price: 550, lookup: 'wi26_13plus_half4', legacy: true },
      { id: 'full3', label: '3 FULL DAYS', price: 715, lookup: 'wi26_13plus_full3', legacy: true }, { id: 'week', label: 'WEEKLY (Mon–Thu)', price: 795, lookup: 'wi26_13plus_week', by: 'week' }] },
  { id: 'wiu13', from: '2026-12-21', to: '2026-12-31', weekdays: [1, 2, 3, 4], closed: ['2026-12-25'], halfOnly: ['2026-12-24', '2026-12-31'], name: 'U-13 | Winter Camp 2026', product: 'prod_VUkyFDuTo7pXai', dates: 'Dec 21–31 · Mon–Thu · closed Dec 25 · Dec 24 and Dec 31 are half days only', ages: 'Ages 10–12', blurb: 'Half day 9–12, full day 9–3 (Mon–Wed): athletic development, tennis, mental and match analysis. Dec 24 and 31 half days only.',
    options: [
      { id: 'half', label: 'HALF DAY – DROP IN', price: 150, lookup: 'wi26_u13_half_dropin', by: 'day' }, { id: 'full', label: 'FULL DAY', price: 250, lookup: 'wi26_u13_full_dropin', by: 'day', full: true },
      { id: 'half3', label: '3 HALF DAYS', price: 350, lookup: 'wi26_u13_half3', legacy: true }, { id: 'half4', label: '4 HALF DAYS', price: 400, lookup: 'wi26_u13_half4', legacy: true },
      { id: 'full3', label: '3 FULL DAYS', price: 650, lookup: 'wi26_u13_full3', legacy: true }, { id: 'week', label: 'WEEKLY (Mon–Thu)', price: 720, lookup: 'wi26_u13_week', by: 'week' }] },
  { id: 'wiu10', from: '2026-12-21', to: '2026-12-31', weekdays: [1, 2, 3, 4], closed: ['2026-12-25'], halfOnly: ['2026-12-24', '2026-12-31'], name: 'U-10 | Winter Camp 2026', product: 'prod_VUkzheU15PadgU', dates: 'Dec 21–31 · Mon–Thu · closed Dec 25 · Dec 24 and Dec 31 are half days only', ages: '10 & under', blurb: 'Half day 9–12, full day 9–3 (Mon–Wed): athletic development, tennis, afternoon adventures. Dec 24 and 31 half days only.',
    options: [
      { id: 'half', label: 'HALF DAY – DROP IN', price: 125, lookup: 'wi26_u10_half_dropin', by: 'day' }, { id: 'half3', label: '3 HALF DAYS', price: 255, lookup: 'wi26_u10_half3', legacy: true }, { id: 'half4', label: '4 HALF DAYS', price: 340, lookup: 'wi26_u10_half4', legacy: true },
      { id: 'full', label: 'FULL DAY – DROP IN', price: 175, lookup: 'wi26_u10_full_dropin', by: 'day', full: true }, { id: 'full3', label: '3 FULL DAYS', price: 450, lookup: 'wi26_u10_full3', legacy: true }, { id: 'week', label: 'WEEKLY (Mon–Thu)', price: 515, lookup: 'wi26_u10_week', by: 'week' }] },
  /* Summer 2027 (prices final: Antonio, Dec 22, 2026). Ten weeks, Monday to Friday; closed Memorial Day (Mon May 31) and Mon Jul 5 (July 4 is
     a Sunday). 12 & Under has no full day. The soccer hours are not known yet, so no hour is written for it.
     `make`: its product and its prices are created in Stripe by the owners' Sync catalog; until then the camp is not shown for sale. */
  { id: 'summ27_13', from: '2027-06-01', to: '2027-08-06', weekdays: [1, 2, 3, 4, 5], closed: ['2027-07-05'], make: true, name: 'Junior Performance | Summer Camp 2027', product: 'pw_camp_summ27_junior', dates: 'Jun 1–Aug 6 · Mon–Fri · closed Jul 5', ages: 'Ages 13+', blurb: 'Tennis twice a day and fitness. The full day ends at 4 PM.',
    options: [{ id: 'half', label: 'HALF DAY', price: 160, lookup: 'su27_junior_half', by: 'day' }, { id: 'full', label: 'FULL DAY', price: 230, lookup: 'su27_junior_full', by: 'day' }, { id: 'week_half', label: 'WEEK OF HALF DAYS', price: 695, lookup: 'su27_junior_week_half', by: 'week' }, { id: 'week_full', label: 'WEEK OF FULL DAYS', price: 1095, lookup: 'su27_junior_week_full', by: 'week' }] },
  { id: 'summ27_u13', from: '2027-06-01', to: '2027-08-06', weekdays: [1, 2, 3, 4, 5], closed: ['2027-07-05'], make: true, name: '12 & Under | Summer Camp 2027', product: 'pw_camp_summ27_u13', dates: 'Jun 1–Aug 6 · Mon–Fri · closed Jul 5', ages: 'Ages 10–12', blurb: 'Half day 9 AM–12 PM: athletic development and tennis.',
    options: [{ id: 'half', label: 'HALF DAY', price: 165, lookup: 'su27_u13_half', by: 'day' }, { id: 'week_half', label: 'WEEK OF HALF DAYS', price: 595, lookup: 'su27_u13_week_half', by: 'week' }] },
  { id: 'summ27_u10', from: '2027-06-01', to: '2027-08-06', weekdays: [1, 2, 3, 4, 5], closed: ['2027-07-05'], make: true, name: '10 & Under | Summer Camp 2027', product: 'pw_camp_summ27_u10', dates: 'Jun 1–Aug 6 · Mon–Fri · closed Jul 5', ages: '10 & under', blurb: 'Half day 9 AM–12 PM, full day 9 AM–3 PM: athletic development, tennis, afternoon adventures.',
    options: [{ id: 'half', label: 'HALF DAY', price: 100, lookup: 'su27_u10_half', by: 'day' }, { id: 'full', label: 'FULL DAY', price: 150, lookup: 'su27_u10_full', by: 'day' }, { id: 'week_half', label: 'WEEK OF HALF DAYS', price: 395, lookup: 'su27_u10_week_half', by: 'week' }, { id: 'week_full', label: 'WEEK OF FULL DAYS', price: 595, lookup: 'su27_u10_week_full', by: 'week' }] },
  { id: 'summ27_soccer', from: '2027-06-01', to: '2027-08-06', weekdays: [1, 2, 3, 4, 5], closed: ['2027-07-05'], make: true, name: 'Soccer | Summer Camp 2027', product: 'pw_camp_summ27_soccer', dates: 'Jun 1–Aug 6 · Mon–Fri · closed Jul 5', ages: 'Ages 5–12', blurb: 'Small-group soccer training. Ask the front desk for the hours.',
    options: [{ id: 'half', label: 'HALF DAY', price: 100, lookup: 'su27_soccer_half', by: 'day' }, { id: 'full', label: 'FULL DAY', price: 150, lookup: 'su27_soccer_full', by: 'day' }, { id: 'week_half', label: 'WEEK OF HALF DAYS', price: 395, lookup: 'su27_soccer_week_half', by: 'week' }, { id: 'week_full', label: 'WEEK OF FULL DAYS', price: 595, lookup: 'su27_soccer_week_full', by: 'week' }] }
];

/* Pre-paid lesson packages (hours = lessons on the pack) */
const LESSON_PACKAGES = [
  { id: '1hr_i', label: '1 HR | I', hours: 1, price: 200, lookup: 'pack_1hr_i' }, { id: '1hr_ii', label: '1 HR | II', hours: 1, price: 150, lookup: 'pack_1hr_ii' }, { id: '1hr_iii', label: '1 HR | III', hours: 1, price: 120, lookup: 'pack_1hr_iii' }, { id: '1hr_iv', label: '1 HR | IV', hours: 1, price: 100, lookup: 'pack_1hr_iv' }, { id: '1hr_fi', label: '1 HR | FI', hours: 1, price: 130, lookup: 'pack_1hr_fi' },
  { id: '5hrs_i', label: '5 HRS | I', hours: 5, price: 1000, lookup: 'pack_5hrs_i' }, { id: '5hrs_ii', label: '5 HRS | II', hours: 5, price: 750, lookup: 'pack_5hrs_ii' }, { id: '5hrs_iii', label: '5 HRS | III', hours: 5, price: 600, lookup: 'pack_5hrs_iii' }, { id: '5hrs_iv', label: '5 HRS | IV', hours: 5, price: 500, lookup: 'pack_5hrs_iv' },
  { id: '8hrs_i', label: '8 HRS | I', hours: 8, price: 1600, lookup: 'pack_8hrs_i' }, { id: '8hrs_ii', label: '8 HRS | II', hours: 8, price: 1200, lookup: 'pack_8hrs_ii' }, { id: '8hrs_iii', label: '8 HRS | III', hours: 8, price: 960, lookup: 'pack_8hrs_iii' }, { id: '8hrs_iv', label: '8 HRS | IV', hours: 8, price: 800, lookup: 'pack_8hrs_iv' }, { id: '8hrs_fi', label: '8 HRS | FI', hours: 8, price: 1040, lookup: 'pack_8hrs_fi' },
  { id: 'soc_10', label: 'Soccer: Package of 10', hours: 10, price: 960, lookup: 'pack_soccer_10' }, { id: 'soc_10_2', label: 'Soccer: Package of 10 (2 players)', hours: 10, price: 1200, lookup: 'pack_soccer_10_2p' }, { id: 'soc_10_3', label: 'Soccer: Package of 10 (3 players)', hours: 10, price: 1450, lookup: 'pack_soccer_10_3p' },
  { id: 'soc_5', label: 'Soccer: Package of 5', hours: 5, price: 540, lookup: 'pack_soccer_5' }, { id: 'soc_5_2', label: 'Soccer: Package of 5 (2 players)', hours: 5, price: 675, lookup: 'pack_soccer_5_2p' }, { id: 'soc_5_3', label: 'Soccer: Package of 5 (3 players)', hours: 5, price: 810, lookup: 'pack_soccer_5_3p' }
];

/* Private lessons by pro tier — price per player; with 2+ players the price is each. lookup: lesson_<tier>_<n>p_<min>m */
const LESSON_TIERS = {
  'TIER 150': { key: 't150', product: 'prod_VSwkMIzPBMfrak', 1: { 30: 75, 60: 150, 90: 225, 120: 300 }, 2: { 30: 56.25, 60: 112.5, 90: 168.75, 120: 225 } },
  'TIER 120': { key: 't120', product: 'prod_VSwluZnF98aXyH', 1: { 30: 60, 60: 120, 90: 180, 120: 240 }, 2: { 30: 45, 60: 90, 90: 135, 120: 180 } },
  'TIER 100': { key: 't100', product: 'prod_VSwlz6M3y1arWQ', 1: { 30: 50, 60: 100, 90: 150, 120: 200 }, 2: { 30: 25, 60: 50, 90: 75, 120: 100 } },
  'TIER 80': { key: 't80', product: 'prod_VSwnPDTKvEIqSU', 1: { 30: 40, 60: 80 } },
  'FITNESS 110': { key: 'fit110', product: 'prod_VSwnrF7HlXie9a', 1: { 30: 60, 60: 110 }, 2: { 60: 55 }, 3: { 60: 43.34 }, 4: { 30: 17.5, 60: 35 } },
  'SOCCER 120': { key: 'soc120', product: 'prod_VSwqeDA8h0tdWb', 1: { 45: 100, 60: 120 }, 2: { 60: 75, 90: 100 }, 3: { 60: 60, 90: 76.67 } },
  'Sparring': { key: 'sparring', product: 'prod_VSwrEVcItQBJ4t', 1: { 60: 50 } },
  'TEST $1': { key: 'tester', product: 'pw_tester_lesson', 1: { 60: 1 } }                  // the $1 test private (staff test of the card on file), booked like any other
};
const PROS = [
  { name: 'Toño Fernandez', tier: 'TIER 150' }, { name: 'Etienne Dumas', tier: 'TIER 150' }, { name: 'Florian Riglet', tier: 'TIER 150' }, { name: 'Quinnton Vega', tier: 'TIER 150' }, { name: 'Lorenzo Cava', tier: 'TIER 150' }, { name: 'Adam Altschuler', tier: 'TIER 150' }, { name: 'Lan Bale', tier: 'TIER 150' },
  { name: 'Nico Fernandez', tier: 'TIER 120' }, { name: 'Mauricio Paiva', tier: 'TIER 120' }, { name: 'Eric Samuelsson', tier: 'TIER 120' },
  /* owners, Dec 20, 2026: Petr $150, Xavier $150, Ginella $120, Livia $120; Antonio Torri stays at the $1 test price until they say */
  { name: 'Petr Pavlu', tier: 'TIER 150' }, { name: 'Xavier Proulx', tier: 'TIER 150' }, { name: 'Ginella', tier: 'TIER 120' }, { name: 'Livia Pett', tier: 'TIER 120' },
  { name: 'Kamryn Taub', tier: 'TIER 100' }, { name: 'Kate Agnew', tier: 'TIER 100' }, { name: 'Robby Talle', tier: 'TIER 100' },
  { name: 'Tara Malik', tier: 'FITNESS 110' }, { name: 'Jesse Adarme', tier: 'FITNESS 110' }, { name: 'Lukas Hombach', tier: 'SOCCER 120' }, { name: 'Daniel Rila', tier: 'Sparring' },
  { name: 'Antonio Torri', tier: 'TEST $1' }
];
/* How a plan renews: on the 1st of the month (the academy's rule) unless the plan carries `every` (the staff test: every 3 days). */
function cycleOf(plan) { return plan && plan.every ? { interval: plan.every.interval, count: plan.every.count, monthly: false } : { interval: 'month', count: 1, monthly: true }; }
function cycleWord(plan) { const c = cycleOf(plan); return c.monthly ? 'a month' : `every ${c.count > 1 ? c.count + ' ' : ''}${c.interval}${c.count > 1 ? 's' : ''}`; }
const COURTS = { clay: { label: 'Clay court · Non Member', price: 20, lookup: 'court_clay_nonmember' }, hard: { label: 'Hard court · Non Member', price: 20, lookup: 'court_hard_nonmember' } };
const MEMBERSHIP = [{ id: 'm600', label: 'Monthly Court Rentals · $600', price: 600, lookup: 'membership_court_600_monthly' }, { id: 'm900', label: 'Monthly Court Rentals · $900', price: 900, lookup: 'membership_court_900_monthly' }];

/* Every one-time line the engine may sell, by lookup key, with the dollars we expect Stripe to carry. */
/* F-107 (owners, Dec 17, 2026): the Spring semester in one payment, Jan 4 to May 28, 2027, for U8, U10 and Afterschool, by days a week.
   A semester payer has no monthly plan: nothing is charged on the 1st from January to May. */
const SEMESTER = { id: 'spring27', label: 'Spring semester', start: '2027-01-04', end: '2027-05-28', dates: 'Jan 4 – May 28, 2027' };
const SEMESTER_PRICES = { u10path: ['u8', 'U8', 1615, 2195, 3230], u10adv: ['u10', 'U10', 2275, 3225, 4870], afterschool: ['afterschool', 'Afterschool', 3175, 4475, 6895] };
for (const [id, [key, short, a, b, c]] of Object.entries(SEMESTER_PRICES)) {
  const p = PROGRAMS.find((x) => x.id === id);
  if (p) p.semester = [[2, a], [3, b], [5, c]].map(([d, price]) => ({ id: String(d), days: d, price, short, label: `${SEMESTER.label} · ${d} days a week`, lookup: `${key}_spring27_${d}d` }));
}
function oneTimeLines() {
  const out = {};
  const put = (lookup, price, label, kind, extra) => { out[lookup] = Object.assign({ lookup, price, label, kind }, extra || {}); };
  let add = put;
  for (const p of PROGRAMS) {
    add = p.alias ? (lookup, ...rest) => { if (!out[lookup]) put(lookup, ...rest); } : put;   // a borrowed line stays filed under its own program
    for (const w of p.weekly || []) add(w.lookup, w.price, p.short + ' · ' + w.label, 'weekly', { program: p.id, product: p.product, qbo: p.qbo });
    for (const k of p.packs || []) add(k.lookup, k.price, p.short + ' · ' + k.label, 'pack', { program: p.id, product: p.product, qbo: p.qbo, sessions: k.sessions });
    for (const m of p.semester || []) add(m.lookup, m.price, m.short + ' · ' + m.label, 'semester', { program: p.id, product: p.product, qbo: p.qbo, days: m.days, plan: m.id });
    if (p.dropin) add(p.dropin.lookup, p.dropin.price, p.short + ' · ' + p.dropin.label, 'dropin', { program: p.id, product: p.product, qbo: p.qbo });
    for (const d of p.oldDropins || []) add(d.lookup, d.price, p.short + ' · ' + d.label, 'dropin', { program: p.id, product: p.product, qbo: p.qbo });
    if (p.trial) add(p.trial.lookup, p.trial.price, p.short + ' · ' + p.trial.label, 'trial', { program: p.id, product: p.product, qbo: p.qbo });
  }
  add = put;
  for (const c of CAMPS) for (const o of c.options) add(o.lookup, o.price, c.name + ' · ' + o.label, 'camp', Object.assign({ camp: c.id, product: c.product, qbo: 'Camps' }, o.by ? { by: o.by, option: o.id } : {}, o.legacy ? { legacy: true } : {}, c.make ? { make: true } : {}));
  for (const l of LESSON_PACKAGES) add(l.lookup, l.price, 'Lesson package · ' + l.label, 'lesson_package', { hours: l.hours, product: 'prod_VSwr73HB9EzSHx', qbo: l.id.startsWith('soc') ? 'Soccer' : l.id.endsWith('_fi') ? 'Fitness' : 'Private lessons' });
  for (const [tier, t] of Object.entries(LESSON_TIERS)) for (const n of [1, 2, 3, 4]) for (const [min, price] of Object.entries(t[n] || {})) {
    if (tier === 'Sparring') add('sparring_1p_60m', 50, 'Sparring · 1 hour', 'lesson', { tier, players: 1, minutes: 60, product: t.product, qbo: 'Private lessons', byProduct: true });
    else add(`lesson_${t.key}_${n}p_${min}m`, price, `Private lesson · ${tier} · ${n} player${n > 1 ? 's' : ''} · ${min} min${n > 1 ? ' (each)' : ''}`, 'lesson', { tier, players: n, minutes: +min, product: t.product, qbo: tier.startsWith('FITNESS') ? 'Fitness' : tier.startsWith('SOCCER') ? 'Soccer' : tier.startsWith('TEST') ? 'Test' : 'Private lessons' });
  }
  for (const [k, c] of Object.entries(COURTS)) add(c.lookup, c.price, 'Court reservation · ' + c.label, 'court', { court: k, product: 'prod_VSwtDH5VO3FYSZ', qbo: 'Court rentals' });
  return out;
}

function program(id) { return PROGRAMS.find((p) => p.id === id) || null; }
function plan(programId, planId) { const p = program(programId); return p ? p.plans.find((x) => x.id === String(planId)) || null : null; }
/* What the public page and the backend need, without Stripe ids. */
/* The names a family reads (Antonio, Dec 16, 2026: "match the website"; plan R-002): no term label, and the young groups under
   the website's names: Tots (ages 2 to 4), U10 Pathway (5 to 10), U10 Advanced (7 to 10). The catalog `name` stays as it is:
   it is the Stripe product name and the key the Play by Point import matches on. */
/* F-104 (owners, Dec 17, 2026): only U8 and U10 remain. U8 (ages 2 to 8 then; ages 5 to 8 since U4 came back on Dec 18) is the program sold until now as U10 Pathway, at the same
   prices; U10 (ages 7 to 10) is the one sold as U10 Advanced. Tots is not sold any more: its families move to U8 from January, by
   Admin. The program ids and the Stripe prices stay, so plans already running are untouched. */
const DISPLAY = { u10adv: { name: 'U10', short: 'U10', ages: 'Ages 7–10' }, u10path: { name: 'U8', short: 'U8', ages: 'Ages 5–8' }, tots: { name: 'U4', short: 'U4', ages: 'Ages 2–4' } };   // Dec 18, 2026 (owner): Tots is back and is called U4; everything else is as Tots had it
/* soccer (owner decision, Dec 18, 2026, 8:49 AM: "Remove the soccer plans from the app, the old ones"): soccer is being redesigned
   (private lessons and small clinics, prices to come). The old monthly plans are not offered; a plan already running keeps working. */
/* tots came off this list on Dec 18, 2026: "the Tots program comes back under 10 & Under, but named U4, not Tots"; same ages, days, time and prices */
const RETIRED = ['soccer'];                                                            // still read for plans already running, never offered
function display(name) {
  return String(name || '').replace(/\s*\|\s*Fall 2026/i, '').replace(/^(10\s*&\s*Under|10U|U10)\s+Advanced\b/i, 'U10').replace(/^(10\s*&\s*Under|10U|U10)\s+Pathway\b/i, 'U8').replace(/^4\s*&\s*Under\b/i, 'U4').replace(/^Tots\b/i, 'U4').trim();
}
function publicCatalog(today, campFrom) {   // campFrom: the first camp day still on sale (after 9 AM that is tomorrow)
  return { programs: PROGRAMS.filter((p) => !RETIRED.includes(p.id)).map((p) => ({ id: p.id, name: (DISPLAY[p.id] || {}).name || display(p.name), short: (DISPLAY[p.id] || {}).short || display(p.short), sport: p.sport, ages: (DISPLAY[p.id] || {}).ages || p.ages, time: p.time, days: p.days, blurb: p.blurb, hidden: p.hidden === true,
    plans: p.plans.filter((x) => !x.legacy).map(({ id, label, sub, days, monthly, every }) => Object.assign({ id, label, sub, days, monthly }, every ? { every } : {})), weekly: (p.weekly || []).filter((w) => !w.legacy).map(({ id, label, price, lookup }) => ({ id, label, price, lookup })),
    packs: (p.packs || []).filter((k) => !k.legacy).map(({ id, sessions, label, price, lookup }) => ({ id, sessions, label, price, lookup })), semester: (p.semester || []).map(({ id, days, price, label, lookup }) => ({ id, days, price, label, lookup })), dropin: p.dropin ? { label: p.dropin.label, price: p.dropin.price, lookup: p.dropin.lookup } : null, trial: p.trial ? { label: p.trial.label, price: p.trial.price, lookup: p.trial.lookup } : null })),
    term: SEMESTER,
    camps: CAMPS.filter((c) => !today || !c.to || c.to >= today).map((c) => ({ id: c.id, name: c.name, dates: c.dates, ages: c.ages, blurb: c.blurb,
      options: c.options.filter((o) => !o.legacy).map((o) => { const d = campDays(c.id, o.id, campFrom || today); return Object.assign({ id: o.id, label: o.label, price: o.price, lookup: o.lookup }, d ? { by: o.by, days: d } : {}); }).filter((o) => !o.by || o.days.length) })).filter((c) => c.options.length),
    lessonPackages: LESSON_PACKAGES.map(({ id, label, hours, price }) => ({ id, label, hours, price })), pros: PROS, courts: Object.values(COURTS).map(({ label, price }) => ({ label, price })), memberships: MEMBERSHIP.map(({ id, label, price }) => ({ id, label, price })),   /* the Programs & prices page (Dec 22, 2026) */ tiers: Object.fromEntries(Object.entries(LESSON_TIERS).map(([k, v]) => [k, { 1: v[1], 2: v[2], 3: v[3], 4: v[4] }])) };
}

/* F-154 (Dec 22, 2026): what a family can pick for a camp option sold by the day or by the week. A camp carries `weekdays` (0 Sun … 6 Sat).
   By the day: every camp day from today on, without the closed days, and without the half-days-only dates for a full day.
   By the week: every camp week that has not started, named by its first camp day. */
const DOW3 = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON3 = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function campDayLabel(date) { const [y, m, d] = String(date).split('-').map(Number); return DOW3[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] + ' ' + MON3[m - 1] + ' ' + d; }
function campDays(campId, optionId, today) {
  const c = CAMPS.find((x) => x.id === campId); const o = c && c.options.find((x) => x.id === optionId);
  if (!c || !o || !o.by || !Array.isArray(c.weekdays) || !c.from || !c.to) return null;
  const all = []; const [y, m, d] = c.from.split('-').map(Number);
  for (let t = Date.UTC(y, m - 1, d), i = 0; i < 120; i++, t += 864e5) {
    const date = new Date(t).toISOString().slice(0, 10); if (date > c.to) break;
    if (!c.weekdays.includes(new Date(t).getUTCDay()) || (c.closed || []).includes(date)) continue;
    all.push({ date, week: Math.floor((t / 864e5 + 3) / 7) });                                      // weeks run Monday to Sunday
  }
  if (o.by === 'week') {
    const by = new Map(); for (const x of all) { const w = by.get(x.week) || { date: x.date, last: x.date }; w.last = x.date; by.set(x.week, w); }
    return [...by.values()].filter((w) => !today || w.date >= today).map((w) => ({ date: w.date, label: campWeekLabel(w.date, w.last) }));
  }
  return all.filter((x) => (!today || x.date >= today) && !(o.full && (c.halfOnly || []).includes(x.date))).map((x) => ({ date: x.date, label: campDayLabel(x.date) }));
}
function campWeekLabel(a, b) { const f = (x) => { const [, m, d] = x.split('-').map(Number); return MON3[m - 1] + ' ' + d; }; return a.slice(0, 7) === b.slice(0, 7) ? f(a) + '–' + Number(b.slice(8)) : f(a) + '–' + f(b); }
/* The days (or weeks) a family named for one camp line, checked: every one of them on the list, each once, at least one, at most 20.
   Returns them in order with their words, or throws a plain sentence. */
function campDaysPicked(line, picked, today) {
  if (!line || line.kind !== 'camp' || !line.by) return null;
  const list = campDays(line.camp, line.option, today) || []; const word = line.by === 'week' ? 'week' : 'day';
  const fail = (t) => { const e = new Error(t + ' Nothing was charged.'); e.status = 400; e.code = 'days'; throw e; };
  const ask = [...new Set((Array.isArray(picked) ? picked : []).map(String))].sort();
  if (!ask.length) fail(`Pick at least one camp ${word}.`);
  if (ask.length > 20) fail(`Pick at most 20 camp ${word}s at a time.`);
  const got = ask.map((x) => list.find((d) => d.date === x)); if (got.some((x) => !x)) fail(`One of the camp ${word}s is not open any more. Pick again.`);
  return got;
}
/* The camps still to come, one line per camp (the three age groups of one camp are one announcement), the nearest first. */
/* Which camp of a coming camp group fits one player (F-72: the Home banner opened the 13+ camp for every child): the 10 & under
   group goes to the U-10 camp; otherwise the age decides when it is known (under 10, 10 to 12, 13 and over). Unknown: '' and the
   banner opens the camp list, so the parent picks. */
function campFor(group, ids, age) {
  const pick = (re) => (ids || []).find((x) => re.test(x)) || '';
  if (group === 'u10') return pick(/u10$/);
  const a = Number(age); if (!Number.isFinite(a) || a <= 0) return '';
  return a < 10 ? pick(/u10$/) : a < 13 ? pick(/u13$/) : pick(/(^|[^u])13$/);
}
function campsComing(today) {
  const by = new Map();
  for (const c of CAMPS) { if (!c.to || c.to < today) continue; const title = String(c.name).split('|').pop().trim(); const g = by.get(title) || { title, from: c.from, to: c.to, dates: String(c.dates || '').split('·')[0].trim(), ids: [] }; g.ids.push(c.id); if (c.from < g.from) g.from = c.from; by.set(title, g); }
  return Array.from(by.values()).sort((a, b) => (a.from < b.from ? -1 : 1));
}
module.exports = { SEMESTER, campDays, campDaysPicked, campDayLabel, campFor, campsComing, PROGRAMS, CAMPS, LESSON_PACKAGES, LESSON_TIERS, PROS, COURTS, MEMBERSHIP, oneTimeLines, program, plan, publicCatalog, display, cycleOf, cycleWord };
