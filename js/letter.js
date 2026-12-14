/* letter.js — the love letter: tap the sealed envelope, it opens, and the handwritten letter writes itself in
   word by word. Tap (or press Enter on) the paper to show it all at once. Text comes from config.letter. */
(function () {
  "use strict";
  var screens = (window.CapsuleScreens = window.CapsuleScreens || {});
  var $ = function (s) { return document.querySelector(s); };
  var api, L, screenEl, wrap, stage, env, sheet, paper, body, cont;
  var lines = [];
  var st = { opened: false, revealed: false, epoch: 0, timers: [], userScrolled: false };

  function later(fn, ms) { st.timers.push(setTimeout(fn, ms)); }
  function clearTimers() { st.timers.forEach(clearTimeout); st.timers = []; }

  function makeLine(text, cls, kind) {
    var p = document.createElement("p");
    p.className = "ls-line " + cls;
    var words = [];
    String(text).split(/\s+/).filter(Boolean).forEach(function (w) {
      var s = document.createElement("span");
      s.className = "w"; s.textContent = w + " ";
      p.appendChild(s); words.push(s);
    });
    body.appendChild(p);
    lines.push({ el: p, words: words, kind: kind });
  }
  function build() {
    body.textContent = ""; lines = [];
    if (L.greeting) makeLine(L.greeting, "ls-greeting", "greeting");
    (L.paragraphs || []).forEach(function (t) { makeLine(t, "ls-para", "p"); });
    if (L.closing) makeLine(L.closing, "ls-closing", "closing");
    var sig = L.signature || api.cfg.fromName;
    if (sig) makeLine(sig, "ls-signature", "sig");
  }

  function follow(el) {
    if (api.reduce || st.userScrolled) return;
    var r = el.getBoundingClientRect(), vh = window.innerHeight;
    if (r.top > vh * 0.62) screenEl.scrollBy({ top: r.top - vh * 0.4, behavior: "smooth" });
  }
  function finish() {
    if (st.revealed) return;
    st.revealed = true; paper.classList.add("signed");
    later(function () { cont.hidden = false; cont.classList.add("enter"); }, api.reduce ? 0 : 700);
  }
  function startReveal() {
    var per = 75, t = 300;
    lines.forEach(function (ln) {
      ln.words.forEach(function (w, i) { w.style.transitionDelay = (i * per) + "ms"; });
      later(function () { ln.el.classList.add("shown"); follow(ln.el); }, t);
      t += ln.words.length * per + (ln.kind === "p" ? 900 : 500);
    });
    later(finish, t + 300);
  }
  function revealAll() {
    if (st.revealed && lines.every(function (l) { return l.el.classList.contains("shown"); })) return;
    clearTimers();
    lines.forEach(function (ln) {
      ln.words.forEach(function (w) { w.style.transitionDelay = "0ms"; });
      ln.el.classList.add("shown");
    });
    st.revealed = false; finish();
  }

  function open() {
    if (st.opened) return;
    st.opened = true; api.vibrate(25);
    var epoch = st.epoch;
    screenEl.classList.add("lit");
    window.EnvelopeFx.open(env, stage, api.reduce).then(function () {
      if (epoch !== st.epoch) return;
      stage.hidden = true; wrap.classList.add("reading");
      sheet.hidden = false; sheet.classList.add("enter");
      screenEl.scrollTop = 0;
      if (api.reduce) revealAll(); else later(startReveal, 1000);
      paper.focus({ preventScroll: true });
    });
  }

  screens.letter = {
    init: function (a) {
      api = a; L = api.cfg.letter || {};
      screenEl = $('[data-screen="letter"]'); wrap = $("#letter-wrap"); stage = $("#letter-stage"); env = $("#letter-envelope");
      sheet = $("#letter-sheet"); paper = $("#sheet-paper"); body = $("#ls-body"); cont = $("#letter-continue");
      $("#letter-eyebrow").textContent = L.eyebrow || "";
      $("#letter-title").textContent = L.title || "";
      $("#letter-hint").textContent = L.hint || "";
      cont.textContent = L.continueLabel || "Continue";
      if (L.sample && window.console) console.warn("[love-capsule] The love letter is still the SAMPLE text. Edit `letter` in js/config.js, then set sample: false.");
      build();
      env.addEventListener("click", open);
      paper.addEventListener("click", revealAll);
      paper.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); revealAll(); } });
      cont.addEventListener("click", api.next);
      ["wheel", "touchmove"].forEach(function (ev) { screenEl.addEventListener(ev, function () { st.userScrolled = true; }, { passive: true }); });
    },
    enter: function () {},
    leave: function () {},
    reset: function () {
      st.epoch++; clearTimers();
      st.opened = false; st.revealed = false; st.userScrolled = false;
      screenEl.classList.remove("lit"); wrap.classList.remove("reading");
      window.EnvelopeFx.reset(env, stage);
      sheet.hidden = true; sheet.classList.remove("enter"); paper.classList.remove("signed");
      cont.hidden = true; cont.classList.remove("enter");
      build();
    }
  };
})();
