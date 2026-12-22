// PROWORLD — the one list of every page the team uses.
// Read by the Dashboard (/index.html), the page strip (shared/menu.js) and the sign-in (shared/pwauth.js).
// Add or change a page here, nowhere else. A page's `id` is what the access list stores for each person.
//
// status:  here = part of this site · live = in daily use · proto = clickable prototype · plan = written plan
//          page = reference page · report = a dated report · archive = kept for the record
// desk:    with Admin, and only for the front desk, administrators, owners and whoever holds Billing (Nov 13: coaches hold Admin for Attendance and
//          Privates, and that must not open the clients' side)
// opens:   site = on this site, with your PROWORLD sign-in · claude = a page hosted on claude.ai (needs a Claude account)
//          link = a page that lives elsewhere (its own address and key); an owner saves its link once on the Dashboard and it is
//          kept in the database (pageLinks/<id>), never in this public file
// file:    a page copied onto this site: the locked file p/data/<file>.bin, opened at /p?id=<id> (hash = the view it opens at)
// with:    a page that comes with another one (no tick box of its own): whoever has that page has this one too
// section: tools = what we use every day · proto = prototypes & plans · library = playbooks, pages & reports
// door:    which of the five doors in the top bar marks this page (admin · coaches · clients · marketing · library); none = the Dashboard
//
// PROWORLD HQ (Oct 21, 2026): the top bar shows five doors — Dashboard · Admin · Coaches · Clients · Marketing — and the Library.
// A door is one audience's whole world; its menu lists the views inside it (DOORS below). The pages keep their addresses.
(function () {
  "use strict";
  const PAGES = [
    // ── Tools — in daily use ──
    { id: "mkt", section: "tools", door: "marketing", name: "Marketing Command Center", short: "Marketing", color: "", status: "here", opens: "site", menu: true, url: "/marketing", owner: "Marketing",
      desc: "Home with this week's numbers and posts, the two-week plan to approve, Meta ads, and the reports the Sunday and Monday runs post. The idea banks, archive and brief live in its Library." },
    { id: "coach-portal", section: "tools", door: "coaches", name: "Coach Portal · Player Assessments", short: "Coaches", color: "mint", status: "here", opens: "site", menu: true, url: "/portal", owner: "Coaches · Directors",
      desc: "Every player with their coach, the 3-month report (the goals for the next three months, then tennis, fitness, mental, competition and a note from the coach), the weekly contact tracker, videos, the journal and the follow-up checklist, with the branded PDF for parents. The quarterly assessment and the camp reports are parked (Nov 1, 2026)." },
    { id: "tryouts", section: "tools", door: "coaches", name: "Try-outs", short: "Try-outs", color: "mint", status: "here", opens: "site", menu: false, url: "/portal#/tryouts", owner: "Front desk · Coaches",
      desc: "Every try-out from the first call to the decision: date and time, the parent, what we saw, the group offered." },
    { id: "coach-board", section: "tools", door: "coaches", name: "Coach Board", short: "Coach Board", color: "cyan", status: "here", opens: "site", menu: false, url: "/portal#/board", with: "coach-portal", owner: "Directors · Coaches",
      desc: "Rosters by coach, players with no coach yet, try-outs, the Proworld Standard and the quarter commit — from Monday every morning, with a log of every change. Comes with the Coach Portal." },
    { id: "backend", section: "tools", door: "admin", name: "ProWorld Admin", short: "Admin", color: "", status: "here", opens: "site", menu: true, url: "/backend", owner: "Owners · Front desk · Coaches",
      desc: "The academy's own system, replacing Play by Point: front desk, enroll, courts, attendance, players & billing, privates, books, messages. One player record drives everything — a family that enrolls online is on the roster, in the Coach Portal, on the attendance list and on Monday the same minute, and the coaches are told." },
    { id: "billing", section: "tools", door: "admin", name: "Billing · live actions", short: "Billing", color: "orchid", status: "here", opens: "site", url: "/backend#players", owner: "Owners · Front desk",
      desc: "On top of the Admin page: hold or release a player, cancel a plan at month end, charge the card on file, send a family its account link. Without this tick Admin shows billing read-only." },
    { id: "view-families", section: "tools", door: "admin", name: "Open a family's page (read only)", short: "View families", color: "cyan", status: "here", opens: "site", url: "/family", owner: "Owners · chosen administrators",
      desc: "For an administrator only: with this tick the person can open a real family's page from /family and look at it. Nothing can be changed, booked or charged from that view. It does nothing for a coach, a director or the front desk. Owners always can." },
    { id: "enroll", section: "tools", door: "admin", name: "Public enrollment page", short: "Enroll", color: "mint", status: "live", opens: "site", url: "/enroll", with: "backend", owner: "Clients · Front desk",
      desc: "Where families enroll and pay: program, days, parent, Stripe. Open it to see what a family sees, or send the prefilled link from Admin's Enroll tab. No sign-in needed — it is public. Comes with Admin." },
    { id: "prices", section: "tools", door: "admin", name: "Programs & prices", short: "Prices", color: "", status: "here", opens: "site", url: "/prices", owner: "Owners · Admin",   /* F-168 (Dec 22, 2026): a tick box of its own, not part of the Admin page, so a coach holding Admin does not get the price list with it */
      desc: "Everything the academy sells for a price, in one list: programs and plans, packs, camps, private lessons by coach rate, courts and memberships. The app is the source; Stripe and the website follow. Read only for now. Owners see it; for anyone else an owner ticks it." },
    { id: "clients", section: "tools", door: "admin", name: "Clients", short: "Clients", color: "cyan", status: "here", opens: "site", url: "/clients", with: "backend", desk: true, owner: "Front desk · Owners",
      desc: "The client side in one place: the links to send (enroll, courts, privates, the client account), who enrolled online, what families asked for, and a client's account as they see it. Comes with Admin." },
    { id: "family", section: "tools", door: "admin", hide: true, name: "The client account", short: "Client account", color: "cyan", status: "live", opens: "site", url: "/family", with: "backend", desk: true, owner: "Clients · Front desk",
      desc: "Where a parent signs in with the e-mail on file (Google, or an e-mailed link) and sees their own players, coach and schedule, this month's attendance, the reports the coaches marked as sent, their bills and card — and asks the front desk for a court, a private or a plan change. Requests land in the front-desk channel and on Admin's Front desk tab. Comes with Admin." },
    { id: "ai-check", section: "tools", name: "AI & Comms Check", short: "AI check", color: "orchid", status: "here", opens: "site", menu: false, url: "/checks", owner: "Owners · Front desk",
      desc: "Is everything answering? The 2-minute morning glance at the automatic reports, the weekly test messages on every channel (text, WhatsApp, website, Instagram, Messenger), the monthly accounts that switch it all off, and what’s still missing. Every tick is saved with who and when." },
    { id: "desk-live", section: "tools", door: "library", name: "Front Desk · Daily Attendance", short: "Attendance", color: "cyan", status: "live", opens: "link", owner: "Front desk",
      desc: "Today's expected players by session from Monday and the roster, what needs fixing, and the Play by Point check-in compare. Refreshes every 5 minutes. Its own page, opened with a saved link." },
    { id: "directors-live", section: "tools", door: "library", name: "Directors Dashboard", short: "Directors", color: "cyan", status: "live", opens: "link", owner: "Directors",
      desc: "The roster by director, group and coach, family-contact coverage and the overnight Monday check. Refreshes every 5 minutes. Its own page, opened with a saved link." },
    // ── Start here ──
    { id: "start", section: "library", door: "library", name: "Start here · how HQ works", short: "Start here", color: "mint", status: "page", opens: "site", url: "/start", owner: "Everyone",
      desc: "The one-page tour of PROWORLD HQ: the top bar and how to move, the Dashboard, every door and its tabs, the Library, what runs by itself, and the five screens each role uses most — sized to the doors the reader holds. Opens for everyone on the staff list." },
    // ── Prototypes & plans ──
    { id: "comms-plan", section: "proto", name: "Coach Comms Plan", color: "gray", status: "plan", opens: "site", url: "/p?id=comms-plan", file: "comms-plan", owner: "Leadership · Directors",
      desc: "Aug 18, 2026 — how coaches talk to families: JustCall for calls and texts on one number per coach, Pipedrive as the family record, WhatsApp for video, the six-week rollout with owners, the running cost and the open items. Since then: the whole team went live on JustCall (Sept 24) and the coverage engine nudges coaches and posts the 8 AM digest." },
    { id: "inbox-brief", section: "proto", name: "One Inbox Brief", color: "gray", status: "plan", opens: "site", url: "/p?id=inbox-brief", file: "inbox-brief", owner: "Leadership · Front desk",
      desc: "Aug 13, 2026 — where the AI concierge stood, why the ready-made WhatsApp connections from JustCall and Pipedrive would break it, and the plan to make Pipedrive the one inbox for every message from a family." },
    { id: "pipeline", section: "proto", name: "Player Pipeline Playbook", color: "orchid", status: "plan", opens: "site", url: "/p?id=pipeline", file: "pipeline", owner: "Marketing · Leadership",
      desc: "Our own Meta ads, fast follow-up and trial offers for tennis and soccer: what we copy, what we already have, the four-week build, the offer, the targets and the next steps (Oct 9, 2026)." },
    { id: "player-system", section: "proto", name: "Player System · team briefing", color: "gray", status: "plan", opens: "site", url: "/p?id=player-system", file: "player-system", owner: "Leadership",
      desc: "Sept 7, 2026: how a lead becomes a player — Pipedrive → Monday → the Motherboard sheet → JustCall → the AI layer → the directors — what is live and what is not yet." },
    { id: "ops", section: "proto", name: "Ops Autopilot · the plan", color: "gray", status: "plan", opens: "site", url: "/p?id=ops", file: "ops", owner: "Operations",
      desc: "Aug 23, 2026, living document: four phases to automate the attendance cross-check, renewals and the accounting prep, with who does what." },
    // ── Playbooks, pages & reports ──
    { id: "thanksgiving", section: "library", name: "Thanksgiving Camp Pricing", color: "orchid", status: "report", opens: "site", url: "/p?id=thanksgiving", file: "thanksgiving", owner: "Marketing · Leadership",
      desc: "Oct 14, 2026 — Thanksgiving week prices against the local camps and academies, per day: where we sit, the drop-in edge, and the price questions to settle before publishing." },
    { id: "sunday-preview", section: "library", name: "Sunday Plan Preview", color: "", status: "report", opens: "site", url: "/p?id=sunday-preview", file: "sunday-preview", owner: "Marketing",
      desc: "Oct 14, 2026 — what the Sunday Oct 18 run builds: the two weeks Oct 18–31, post by post, with the notes to fix before approving." },
    { id: "leads", section: "library", name: "How Leads Reach You", color: "orchid", status: "page", opens: "site", url: "/p?id=leads", file: "leads", owner: "Front desk · Marketing",
      desc: "For the front desk: how the concierge handles website, text, WhatsApp and Instagram messages, when a lead is handed over, and the rule that a human reply stops the AI." },
    { id: "soccer", section: "library", name: "Soccer, Simplified", color: "", status: "page", opens: "site", url: "/p?id=soccer", file: "soccer", owner: "Marketing · Families",
      desc: "The soccer clinic program page: ages 5–12, Tuesday / Thursday / Saturday, monthly prices, add-ons and the family FAQ." },
    { id: "ads-audit", section: "library", name: "Fall 2026 Ads Audit", color: "orchid", status: "report", opens: "site", url: "/p?id=ads-audit", file: "ads-audit", owner: "Marketing",
      desc: "Aug 24, 2026 — the Fall Program Meta campaign, Aug 11–23: spend, leads, cost per lead, tennis vs soccer, placements, who saw it, and the fixes." },
    { id: "inbox-audit", section: "library", name: "Instagram Inbox Audit", color: "orchid", status: "report", opens: "site", url: "/p?id=inbox-audit", file: "inbox-audit", owner: "Marketing · Front desk",
      desc: "Sept 1, 2026 — 120 Instagram DM threads checked against Pipedrive: the unanswered enquiries, the families, and the lesson that no DM had become a lead." },
    { id: "attendance", section: "library", name: "Daily Attendance Check", color: "cyan", status: "report", opens: "site", url: "/p?id=attendance", file: "attendance", owner: "Front desk",
      desc: "Aug 28, 2026 — one day of the parallel run: the coaches' court lists matched against Play by Point, the conflicts and the unpaid balances." },
    { id: "alo", section: "library", name: "The Alo Playbook", color: "gray", status: "report", opens: "site", url: "/p?id=alo", file: "alo", owner: "Leadership",
      desc: "Aug 27, 2026 — strategy memo: how Alo built a lifestyle brand, and the case for a tennis lifestyle brand built from the academy." },
    { id: "cult", section: "library", name: "The Cult Engine", color: "gray", status: "report", opens: "site", url: "/p?id=cult", file: "cult", owner: "Leadership · Marketing",
      desc: "Aug 28, 2026 — community and social strategy 2026 → 2028: serialized academy content and the rooms the algorithm can't touch." },
    { id: "launch", section: "library", name: "The Proworld Launch File", color: "gray", status: "report", opens: "site", url: "/p?id=launch", file: "launch", owner: "Leadership",
      desc: "Aug 27, 2026 — five exercises: the investor autopsy, the existing customer, a $0 launch sequence, the competitive blind-spot map and the path to first revenue." },
    { id: "parked-reports", section: "library", door: "coaches", name: "Parked reports · the quarterly assessment, the monthly report, the camp reports", short: "Parked", color: "gray", status: "parked", opens: "site", url: "/portal#/parked", with: "coach-portal", owners: true, owner: "Owners",
      desc: "Parked Nov 1, 2026: the full quarterly assessment (HP, Under 12, Under 10 progress), the monthly report and the two camp reports. Coaches write the 3-month report instead; everything on file still opens, and an owner can still start a parked one from a player's page." },
    { id: "tennis-tryout", section: "library", name: "Tennis Section Try-Out", color: "gray", status: "archive", opens: "site", url: "/p?id=tennis-tryout", file: "tennis-tryout", owner: "Leadership",
      desc: "The five ways a coach could fill the Tennis part of the quarterly (A–E). Decided Oct 8, 2026: option C is live in the Coach Portal." }
  ];
  // ── The doors (PROWORLD HQ): what the top bar shows. A door opens its page; its menu lists the views inside it — only the
  //    ones the person may open (`page` on an item, else the door's). `page` on the door = who sees the door at all.
  /* The clean menu (Nov 17, 2026 — the audit Antonio asked for: "keep our user menu super clean… maybe one big library"): each door lists
     only what people run the academy with. The Clients door is gone (its pages are staff work about clients: they live under Admin, and
     "View as" shows the client's own side). Books is a door of its own for the two owners. The Library is the owners' too; what is no
     longer used sits in its Archive (REVIEW below), where every page still opens. */
  const DOORS = [
    { id: "admin", name: "Admin", href: "/backend", page: ["backend"], items: [
      { name: "Front desk", href: "/backend#desk" }, { name: "Attendance", href: "/backend#attendance" }, { name: "Players & billing", href: "/backend#players" },
      { name: "Courts", href: "/backend#courts" }, { name: "Privates", href: "/backend#privates" }, { name: "Messages", href: "/backend#messages" },
      { name: "Enroll · the link", href: "/backend#enroll" }, { name: "Parent news", href: "/backend#news" },
      { name: "Clients · enrolled online, requests", href: "/clients", page: "clients" }, { name: "Programs & prices", href: "/prices", page: "prices" }, { name: "Open a family\u2019s page (read only)", href: "/family" } ] },
    { id: "coaches", name: "Coaches", href: "/portal", page: ["coach-portal"], items: [   // the front desk reaches Try-outs from Admin
      { name: "Reminders", href: "/portal", page: "coach-portal" }, { name: "Players", href: "/portal#/players", page: "coach-portal" },
      { name: "Contact", href: "/portal#/messages", page: "coach-portal" }, { name: "Privates", href: "/backend#privates", page: "backend" },
      { name: "Calendar", href: "/portal#/calendar", page: "coach-portal" },   // Nov 19, 2026: each coach's week — academy hours, privates, open times
      // for directors and owners (shared/design.js keeps these from a coach)
      { name: "Coach Board", href: "/portal#/board", page: "coach-portal" },
      { name: "Attendance", href: "/backend#attendance", page: "backend" }, { name: "Parent news", href: "/backend#news", page: "backend" } ] },   // Nov 19, 2026: Text a group lives inside Contact ("New message → A group"), no longer a page of its own   // Nov 17: the group text (a whole group, or who trains that day) is back in the directors' menu
    { id: "marketing", name: "Marketing", href: "/marketing", page: ["mkt"], items: [
      { name: "Report", href: "/marketing#home" }, { name: "Create · the 2-week plan", href: "/marketing#fortnight" }, { name: "Execute", href: "/marketing#execute" },
      { name: "Ads", href: "/marketing#ads" }, { name: "Coach assignments", href: "/marketing#assignments" }, { name: "AI replies", href: "/marketing#aireplies" } ] },
    { id: "books", name: "Books", href: "/backend#books", page: ["backend"], owners: true, items: [] },   // the money side, for the two owners only
    { id: "library", name: "Library", href: "/#library", page: null, owners: true, items: [] }
  ];
  const SECTIONS = [
    { id: "tools", label: "Tools — in daily use", color: "" },
    { id: "proto", label: "Library · prototypes & plans", color: "cyan" },
    { id: "library", label: "Library · playbooks, pages & reports", color: "orchid" }
  ];
  // Outside tools with their own logins. Shown to owners and administrators on the Dashboard.
  const OUTSIDE = [
    { name: "proworldacademy.com", url: "https://proworldacademy.com" },
    { name: "Instagram", url: "https://www.instagram.com/proworldacademy/" },
    { name: "Meta Ads Manager", url: "https://adsmanager.facebook.com/" },
    { name: "Metricool", url: "https://app.metricool.com" },
    { name: "Monday", url: "https://monday.com" },
    { name: "Slack", url: "https://proworldteam.slack.com" },
    { name: "Pipedrive", url: "https://app.pipedrive.com" },
    { name: "Play by Point", url: "https://book.proworldtennis.net" },
    { name: "Canva", url: "https://www.canva.com" },
    { name: "Webflow", url: "https://webflow.com/dashboard" },
    { name: "QuickBooks", url: "https://qbo.intuit.com" },
    { name: "Google Drive", url: "https://drive.google.com" }
  ];
  const all = PAGES.filter((p) => !p.with).map((p) => p.id);
  // Starting points when you add a person. After that, tick or untick any page for that person.
  const PRESETS = {
    marketing: { label: "Marketing", pages: ["start", "mkt", "leads", "soccer", "pipeline", "thanksgiving", "sunday-preview", "ads-audit", "inbox-audit", "cult", "alo", "launch"] },
    editor: { label: "Video editor", pages: ["start", "mkt"] },
    coach: { label: "Coach", pages: ["start", "coach-portal", "tryouts", "backend"] },
    director: { label: "Tennis director", pages: ["start", "coach-portal", "tryouts", "backend", "attendance"], director: true },   // role "director" on the staff record: everything inside Coaches (Oct 24)
    desk: { label: "Front desk", pages: ["start", "tryouts", "desk-live", "ai-check", "backend", "billing", "attendance", "leads", "inbox-brief"] },
    admin: { label: "Administrator", pages: all.filter(function (x) { return x !== "view-families"; }), admin: true },   // opening a family's page is never part of a preset: an owner switches it on per person (Antonio, Dec 21, 2026)
    none: { label: "Nothing yet", pages: [] }
  };
  // People on the staff list from before the Dashboard had sign-in (added in the Coach Portal) carry no page list:
  // they keep exactly what they had. The database rules say the same thing.
  const LEGACY = ["coach-portal", "tryouts"];
  // Pages that used to exist under another id: whoever had the old one has the new one.
  const ALIAS = { "be-owner": "backend", "be-desk": "backend", "be-coach": "backend", "be-parent": "backend" };
  const STATUS_LABEL = { here: "Live", live: "Live", proto: "Prototype", plan: "Plan", page: "Page", report: "Report", archive: "Archive", parked: "Parked" };
  const OPENS_LABEL = { site: "", claude: "Opens in Claude", link: "Its own page" };
  /* The Archive (Nov 17, 2026; it was "To review" since Nov 13). Pages nobody runs the academy with: out of Today, the menus and the
     Library, listed for the owners under Library → Archive with the reason. Nothing is deleted or switched off: each page still opens
     and keeps its access, and its file stays in this repository. To bring one back, delete its line here. */
  const REVIEW = {
    "ai-check": "A daily tick list of 17 checks; none were ticked.",
    "desk-live": "The old Monday attendance view. Admin → Attendance replaced it.",
    "directors-live": "The old Monday directors view. Monday is retired.",
    "comms-plan": "A plan from before the Coach Portal had Contact. Built since.",
    "inbox-brief": "A plan for one inbox. The portal's chats and the concierge cover it.",
    "pipeline": "A playbook draft. Not linked to anything live.",
    "player-system": "A team briefing from the first build. Out of date.",
    "ops": "The automation plan from August. Most of it is built or dropped.",
    "sunday-preview": "A one-off preview of the Sunday run.",
    "attendance": "A report from the Monday-era attendance cross-check.",
    "ads-audit": "A one-time audit from the fall. Marketing → Report carries the live numbers.",
    "inbox-audit": "A one-time audit of the Instagram inbox.",
    "alo": "A reference deck. Read once.",
    "cult": "A reference deck. Read once.",
    "launch": "The launch file from the first week.",
    "tennis-tryout": "An archived try-out experiment.",
    "parked-reports": "The old quarterly, monthly and camp reports, parked since Nov 1."
  };
  /* Views that left the menus and open only from here, or from a link on their own page. */
  const REVIEW_VIEWS = [
    { name: "Standard & commit", href: "/portal#/commit", why: "To do: the quarter targets still have to be built with the directors. Archived until then." },
    { name: "Marketing · Workflow", href: "/marketing#workflow", why: "The production workflow as a page. The three steps cover it." },
    { name: "Marketing · More", href: "/marketing#database", why: "The classic Marketing screens: banks, archive, history, the season." },
    { name: "Weekly contact (the full list)", href: "/portal#/contact", why: "Still in use: Reminders links to it. Listed here so it has one more way in." },
    { name: "Follow-up", href: "/portal#/followup", why: "Still in use: Reminders links to it." }
  ];
  /* "View as" by role (Nov 17, 2026): the owners look at a whole side without picking a person. A stand-in record per side, with the pages
     that side's preset gives. A coach's screens depend on whose players they are, so Coaches asks for a coach (shared/design.js). */
  const VIEW_ROLES = {
    admin: { label: "Admin · the front desk", rec: { name: "Front desk", role: "desk", active: true, pages: PRESETS.desk.pages.slice() } },
    marketing: { label: "Marketing", rec: { name: "Marketing", role: "marketing", active: true, pages: PRESETS.marketing.pages.slice() } }
  };
  window.PW_PAGES = { VIEW_ROLES, PAGES, DOORS, SECTIONS, OUTSIDE, PRESETS, LEGACY, ALIAS, ALL: all, STATUS_LABEL, OPENS_LABEL, REVIEW, REVIEW_VIEWS };
})();
