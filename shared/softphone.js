/* THE PHONE INSIDE THE APP (owners' call of Dec 21, 2026; claude/app-prompt-dec21.md part 3, claude/phone-system-plan.md stage 2).
   A coach calls a family and picks up a family's call here, on the coach's own ProWorld number, with no second app. Twilio carries
   the call; the engine hands this page a one-hour pass (GET /api/voice/token) and tells Twilio what to do (lib/voice.js).

   It stays out of the way until two things are true: an owner has connected Twilio on the Dashboard, and this person was given a
   number. Until then nothing loads and a phone number on the page is a plain link, as before. Once both are true, pressing a phone
   number on the page calls it from here, and a small bar at the bottom shows the call: who, how long, Mute, Hang up; a family's
   call rings the same bar with Answer and Decline. Nothing is recorded. The key never comes to this page: only the pass does. */
(function () {
  "use strict";
  if (window.PWPhone) return;
  var SDK = "/shared/vendor/twilio-voice-2.19.2.min.js";
  var P = { ready: false, number: "", device: null, call: null, state: "idle", label: "", since: 0, muted: false, err: "", tick: 0 };
  var bar = null;
  var esc = function (s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); };
  var pretty = function (n) { var d = String(n || "").replace(/\D/g, ""); if (d.length === 11 && d[0] === "1") d = d.slice(1); return d.length === 10 ? "(" + d.slice(0, 3) + ") " + d.slice(3, 6) + "-" + d.slice(6) : String(n || ""); };
  var clock = function () { var s = Math.max(0, Math.round((Date.now() - P.since) / 1000)); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); };
  function auth() { try { return window.PWAuth && window.PWAuth.auth ? window.PWAuth.auth() : null; } catch (e) { return null; } }
  async function pass() {
    var a = auth(); if (!a || !a.currentUser) return { ready: false };
    var tok = await a.currentUser.getIdToken(); var r = await fetch("/api/voice/token", { headers: { authorization: "Bearer " + tok } });
    if (!r.ok) return { ready: false }; return r.json();
  }
  function loadSdk() { return new Promise(function (ok, no) { if (window.Twilio && window.Twilio.Device) return ok(); var s = document.createElement("script"); s.src = SDK; s.async = true; s.onload = function () { window.Twilio && window.Twilio.Device ? ok() : no(new Error("The phone did not load.")); }; s.onerror = function () { no(new Error("The phone did not load. Check the connection.")); }; document.head.appendChild(s); }); }

  function paint() {
    if (P.state === "idle" && !P.err) { if (bar) { bar.remove(); bar = null; } return; }
    if (!bar) { bar = document.createElement("div"); bar.id = "pw-phone"; bar.setAttribute("role", "region"); bar.setAttribute("aria-label", "Phone call");
      bar.style.cssText = "position:fixed;left:50%;transform:translateX(-50%);bottom:calc(14px + env(safe-area-inset-bottom,0px));z-index:2147483000;box-sizing:border-box;width:min(560px,calc(100vw - 20px));background:#0A0A0A;color:#fff;border-radius:22px;padding:14px 16px;display:flex;gap:10px 14px;align-items:center;flex-wrap:wrap;box-shadow:0 12px 40px rgba(0,0,0,.35);font:500 15px/1.3 'Aeonik Pro',Aeonik,system-ui,sans-serif";
      bar.addEventListener("click", onBar); document.body.appendChild(bar); }
    var btn = function (k, t, kind) { return '<button type="button" data-ph="' + k + '" style="min-height:44px;padding:0 18px;border-radius:22px;border:1px solid ' + (kind === "go" ? "#E2FE78" : kind === "stop" ? "#F59AC9" : "rgba(255,255,255,.45)") + ";background:" + (kind === "go" ? "#E2FE78" : kind === "stop" ? "#F59AC9" : "transparent") + ";color:" + (kind ? "#0A0A0A" : "#fff") + ';font:700 14px/1 inherit;cursor:pointer">' + t + "</button>"; };
    var line = P.state === "ringing" ? "Calling " + esc(P.label) + "\u2026" : P.state === "incoming" ? "Call from " + esc(P.label) : P.state === "live" ? esc(P.label) + ' \u00b7 <span data-ph-clock>' + clock() + "</span>" + (P.muted ? " \u00b7 muted" : "") : esc(P.err);
    var btns = P.state === "incoming" ? btn("answer", "Answer", "go") + btn("decline", "Decline", "stop") : P.state === "live" ? btn("mute", P.muted ? "Unmute" : "Mute") + btn("hang", "Hang up", "stop") : P.state === "ringing" ? btn("hang", "Cancel", "stop") : btn("close", "Close");
    bar.innerHTML = '<div style="flex:1 1 200px;min-width:0" aria-live="polite"><small style="display:block;font-size:11.5px;letter-spacing:.12em;text-transform:uppercase;color:#E2FE78;font-weight:700">ProWorld phone' + (P.number ? " \u00b7 " + esc(pretty(P.number)) : "") + '</small><span style="display:block;overflow-wrap:anywhere">' + line + '</span></div><div style="display:flex;gap:8px;flex-wrap:wrap">' + btns + "</div>";
  }
  function end(msg) { P.call = null; P.state = "idle"; P.muted = false; P.err = msg || ""; clearInterval(P.tick); paint(); if (msg) setTimeout(function () { if (P.state === "idle") { P.err = ""; paint(); } }, 6000); }
  function wire(call) {
    P.call = call;
    call.on("accept", function () { P.state = "live"; P.since = Date.now(); clearInterval(P.tick); P.tick = setInterval(function () { var c = bar && bar.querySelector("[data-ph-clock]"); if (c) c.textContent = clock(); }, 1000); paint(); });
    call.on("disconnect", function () { end(""); }); call.on("cancel", function () { end("Missed call from " + P.label + "."); }); call.on("reject", function () { end(""); });
    call.on("error", function (e) { end(/permission|NotAllowed|31402|31208/i.test(String(e && (e.message || e.code))) ? "Allow the microphone for this app to call from here." : "The call did not go through. Try again."); });
  }
  function onBar(ev) { var t = ev.target.closest("[data-ph]"); if (!t) return; var k = t.getAttribute("data-ph");
    try {
      if (k === "answer" && P.call) { P.call.accept(); P.state = "live"; P.since = Date.now(); paint(); }
      else if (k === "decline" && P.call) { P.call.reject(); end(""); }
      else if (k === "hang" && P.call) { P.call.disconnect(); end(""); }
      else if (k === "mute" && P.call) { P.muted = !P.muted; P.call.mute(P.muted); paint(); }
      else if (k === "close") { P.err = ""; paint(); }
    } catch (e) { end("That did not work. Try again."); } }

  async function start() {
    if (P.device || P.starting) return; P.starting = true;
    try {
      var j = await pass(); if (!j || !j.ready || !j.canCall || !j.token) { P.starting = false; return; }        // not connected, or no number for this person: stay out of the way
      await loadSdk();
      var dev = new window.Twilio.Device(j.token, { codecPreferences: ["opus", "pcmu"], closeProtection: true });
      dev.on("incoming", function (call) { if (P.call) { try { call.reject(); } catch (e) { /* busy */ } return; } var who = ""; try { who = call.customParameters && call.customParameters.get("who"); } catch (e) { who = ""; } P.label = who || pretty(call.parameters && call.parameters.From) || "a family"; P.state = "incoming"; wire(call); paint(); });
      dev.on("tokenWillExpire", async function () { try { var n = await pass(); if (n && n.token) dev.updateToken(n.token); } catch (e) { /* the next call asks again */ } });
      dev.on("error", function (e) { if (P.state !== "idle") end("The phone lost its connection. Try again."); else console.warn("phone", e && e.message); });
      await dev.register(); P.device = dev; P.number = j.number || ""; P.ready = true; document.documentElement.setAttribute("data-pw-phone", "on");
    } catch (e) { console.warn("phone not started", e && e.message); }
    P.starting = false;
  }
  async function call(number, label) {
    if (!P.ready || !P.device) return false; if (P.call) { P.err = "You are already on a call."; paint(); return true; }
    var to = String(number || "").replace(/[^\d+]/g, ""); if (to.replace(/\D/g, "").length < 10) return false;
    P.label = label || pretty(to); P.state = "ringing"; P.err = ""; paint();
    try { var c = await P.device.connect({ params: { To: to } }); wire(c); } catch (e) { end(/permission|NotAllowed/i.test(String(e && e.message)) ? "Allow the microphone for this app to call from here." : "The call did not go through. Try again."); }
    return true;
  }
  /* a phone number on the page: when the phone is on, it calls from here; when it is not, the link works as it always did */
  document.addEventListener("click", function (ev) {
    if (!P.ready) return; var a = ev.target && ev.target.closest ? ev.target.closest('a[href^="tel:"]') : null; if (!a || a.hasAttribute("data-phone-out")) return;
    ev.preventDefault(); var small = a.querySelector("small"); call(a.getAttribute("href").slice(4), small ? small.textContent.trim() : "");
  }, true);
  window.PWPhone = { call: call, start: start, state: function () { return { ready: P.ready, number: P.number, on: P.state }; } };
  var tries = 0; (function wait() { var a = auth(); if (a && a.onAuthStateChanged) { a.onAuthStateChanged(function (u) { if (u) start(); }); return; } if (++tries < 40) setTimeout(wait, 500); })();
})();
