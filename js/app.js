/* app.js — screen router, welcome, questions, voice message.
   The letter and gallery live in their own modules (js/letter.js, js/gallery.js) and register themselves in
   window.CapsuleScreens with { init, enter, leave, reset }. No Drive upload or reaction recording yet. */
(function () {
  "use strict";
  var cfg = window.CAPSULE_CONFIG, U = window.AudioUtils;
  var screens = window.CapsuleScreens = window.CapsuleScreens || {};
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var REDUCE = !!(window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches);
  function vibrate(ms) { if (navigator.vibrate) try { navigator.vibrate(ms); } catch (e) {} }

  var FLOW = ["welcome", "reactions", "questions", "voice", "letter", "gallery", "review", "ending"];
  var STEP_LABELS = { welcome: "Welcome", reactions: "Recording", questions: "Questions", voice: "Voice message", letter: "Love letter", gallery: "Photos", review: "Seal", ending: "Ending" };
  var state = { screen: "welcome", qIndex: 0, answers: {}, busy: false };

  /* ---------- text from config ---------- */
  document.title = cfg.title;
  $("#welcome-eyebrow").textContent = cfg.welcome.eyebrow;
  $("#welcome-title").textContent = cfg.title;
  $("#welcome-lede").textContent = cfg.welcome.invitation;
  $("#seal-label").textContent = cfg.welcome.button;
  $("#ending-title").textContent = cfg.ending.title;
  $("#ending-sub").textContent = cfg.ending.subtitle;
  var V = cfg.voice || {};
  $("#voice-eyebrow").textContent = V.eyebrow || "";
  $("#voice-title").textContent = V.title || "";
  $("#env-hint").textContent = V.hint || "";
  $("#voice-continue").textContent = V.continueLabel || "Continue";

  /* ---------- progress dots (hidden on welcome) ---------- */
  var stepsEl = $("#steps");
  FLOW.filter(function (n) { return n !== "welcome" && n !== "reactions"; }).forEach(function (name) {
    var li = document.createElement("li");
    li.dataset.step = name; li.title = STEP_LABELS[name];
    stepsEl.appendChild(li);
  });
  function paintSteps() {
    var idx = FLOW.indexOf(state.screen);
    $$("li", stepsEl).forEach(function (li) {
      var i = FLOW.indexOf(li.dataset.step);
      li.className = i < idx ? "done" : i === idx ? "current" : "";
      if (i === idx) li.setAttribute("aria-current", "step"); else li.removeAttribute("aria-current");
    });
    $("#topbar").hidden = state.screen === "welcome" || state.screen === "reactions";
  }

  /* ---------- router ---------- */
  function enterHooks(name) {
    log("screen_enter", { screen: name });
    if (name === "questions") renderQuestion(false);
    if (name === "voice") prepareVoice();
    if (screens[name] && screens[name].enter) screens[name].enter();
  }
  function leaveHooks(name) {
    if (name === "voice") pauseVoice();
    if (screens[name] && screens[name].leave) screens[name].leave();
  }
  function log(t, d) { if (window.Capsule) window.Capsule.log(t, d); }
  function goTo(name) {
    if (state.busy || name === state.screen || FLOW.indexOf(name) < 0) return;
    state.busy = true;
    var leaving = state.screen;
    var from = $('[data-screen="' + leaving + '"]');
    var to = $('[data-screen="' + name + '"]');
    from.classList.remove("enter"); from.classList.add("leave");
    setTimeout(function () {
      from.classList.remove("is-active", "leave");
      leaveHooks(leaving);
      to.classList.add("is-active", "enter");
      to.scrollTop = 0;
      state.screen = name; paintSteps();
      var focusTarget = $("h1,h2", to); if (focusTarget) { focusTarget.setAttribute("tabindex", "-1"); focusTarget.focus({ preventScroll: true }); }
      enterHooks(name);
      setTimeout(function () { state.busy = false; }, 350); // taps right after a screen appears must not be dropped
      setTimeout(function () { to.classList.remove("enter"); }, 900);
    }, 520);
  }
  function next() { var i = FLOW.indexOf(state.screen); if (i < FLOW.length - 1) goTo(FLOW[i + 1]); }
  // Developer shortcut: index.html?preview=letter jumps straight to a screen.
  function jump(name) {
    var from = $('[data-screen="' + state.screen + '"]'), to = $('[data-screen="' + name + '"]');
    from.classList.remove("is-active"); to.classList.add("is-active", "enter");
    state.screen = name; paintSteps(); enterHooks(name);
    setTimeout(function () { to.classList.remove("enter"); }, 900);
  }

  /* ---------- welcome ---------- */
  $("#seal-btn").addEventListener("click", function () {
    var b = this; if (b.classList.contains("breaking")) return;
    b.classList.add("breaking"); vibrate(30);
    setTimeout(function () { goTo(screens.reactions && screens.reactions.available() ? "reactions" : "questions"); b.classList.remove("breaking"); }, 650);
  });

  /* ---------- questions ---------- */
  var qInput = $("#q-input"), qNext = $("#q-next"), qBack = $("#q-back");
  function renderQuestion(animate) {
    var q = cfg.questions[state.qIndex], total = cfg.questions.length;
    $("#q-count").textContent = "Question " + (state.qIndex + 1) + " of " + total;
    var pct = (state.qIndex / total) * 100;
    $("#q-bar-fill").style.width = pct + "%"; $(".q-bar").setAttribute("aria-valuenow", Math.round(pct));
    $("#q-prompt").textContent = q.prompt;
    qInput.placeholder = q.placeholder || "";
    qInput.value = state.answers[q.id] || "";
    qNext.textContent = state.qIndex === total - 1 ? "Seal my answers" : "Next";
    qNext.disabled = !qInput.value.trim();
    qBack.disabled = state.qIndex === 0;
    if (animate) {
      var p = $(".paper"); p.classList.remove("swap"); void p.offsetWidth; p.classList.add("swap");
      qInput.focus({ preventScroll: true });
    }
  }
  qInput.addEventListener("input", function () {
    state.answers[cfg.questions[state.qIndex].id] = qInput.value;
    persistAnswers();
    if (!state.typed) { state.typed = true; log("answer_typing_started", { question: cfg.questions[state.qIndex].id }); }
    qNext.disabled = !qInput.value.trim();
  });
  qNext.addEventListener("click", function () {
    if (qNext.disabled) return;
    state.typed = false;
    log("answer_submitted", { question: cfg.questions[state.qIndex].id, chars: qInput.value.length });
    if (state.qIndex < cfg.questions.length - 1) { state.qIndex++; renderQuestion(true); }
    else { $("#q-bar-fill").style.width = "100%"; setTimeout(next, 350); }
  });
  qBack.addEventListener("click", function () { if (state.qIndex > 0) { state.qIndex--; renderQuestion(true); } });

  /* ---------- voice message ---------- */
  var voice = { loading: null, opened: false, unlocked: false, player: null, epoch: 0 };
  var elEnv = $("#envelope"), elStage = $("#env-stage"), elSlot = $("#player-slot"), elNote = $("#voice-note"), elCont = $("#voice-continue");

  // 1) a file shipped with the site (assets/audio/...), else 2) the preview saved on this device by the Voice Studio.
  function fetchAudio(url) {
    return fetch(url, { cache: "no-cache" }).then(function (r) {
      if (!r.ok) return null;
      var ct = (r.headers.get("content-type") || "").toLowerCase();
      if (ct.indexOf("text/html") >= 0) return null; // some hosts answer 404s with an HTML page
      return r.blob().then(function (b) {
        var t = U.baseType(b.type || ct);
        if (t.indexOf("audio/") !== 0 && t.indexOf("video/") !== 0) t = U.typeForName(url) || "audio/mpeg";
        return b.size ? new Blob([b], { type: t }) : null;
      });
    }).catch(function () { return null; });
  }
  function resolveVoice() {
    var list = [].concat(V.src || []);
    return list.reduce(function (p, url) {
      return p.then(function (found) { return found || fetchAudio(url).then(function (b) { return b ? { blob: b, origin: "file" } : null; }); });
    }, Promise.resolve(null)).then(function (found) {
      if (found || V.allowLocalPreview === false) return found;
      return U.loadVoice().then(function (rec) { return rec && rec.blob ? { blob: rec.blob, origin: "preview" } : null; }).catch(function () { return null; });
    });
  }
  function prepareVoice() { if (!voice.loading) voice.loading = resolveVoice(); }

  function openVoiceEnvelope() {
    if (voice.opened) return;
    voice.opened = true; prepareVoice(); vibrate(25); log("voice_envelope_opened");
    var epoch = voice.epoch;
    window.EnvelopeFx.open(elEnv, elStage, REDUCE)
      .then(function () { return voice.loading; })
      .then(function (found) { if (epoch === voice.epoch) showVoice(found); });
  }
  elEnv.addEventListener("click", openVoiceEnvelope);

  function unlockContinue() {
    if (voice.unlocked) return; voice.unlocked = true;
    elCont.hidden = false; elCont.classList.add("enter");
  }
  function showVoice(found) {
    elStage.hidden = true;
    if (!found) {
      elNote.textContent = "";
      elNote.appendChild(document.createTextNode("No voice message has been added yet. "));
      var a = document.createElement("a"); a.href = "studio.html"; a.textContent = "Open the Voice Studio";
      elNote.appendChild(a); elNote.hidden = false;
      elCont.textContent = "Continue"; unlockContinue();
      return;
    }
    elSlot.hidden = false; elSlot.classList.add("enter");
    voice.player = window.createVoicePlayer(elSlot, {
      blob: found.blob,
      onEnded: function () { log("voice_ended"); unlockContinue(); },
      onPlay: function () { log("voice_play"); },
      onPause: function () { log("voice_pause"); },
      onError: function () { unlockContinue(); } // never leave her stuck if a device can't play the file
    });
    elNote.textContent = (V.caption || "") + (found.origin === "preview" ? "  (Preview saved on this device.)" : "");
    elNote.hidden = !elNote.textContent;
    voice.player.focusPlay();
  }
  function pauseVoice() { if (voice.player) voice.player.pause(); }
  function resetVoice() {
    voice.epoch++;
    if (voice.player) { voice.player.destroy(); voice.player = null; }
    voice.loading = null; voice.opened = false; voice.unlocked = false;
    window.EnvelopeFx.reset(elEnv, elStage);
    elSlot.hidden = true; elSlot.classList.remove("enter"); elNote.hidden = true; elNote.textContent = "";
    elCont.hidden = true; elCont.classList.remove("enter"); elCont.textContent = V.continueLabel || "Continue";
  }
  elCont.addEventListener("click", next);

  /* ---------- ending ---------- */
  $$("[data-next]").forEach(function (b) { b.addEventListener("click", next); });
  $("#restart").addEventListener("click", function () {
    log("restart");
    var done = window.CapsuleReactions ? window.CapsuleReactions.restart() : Promise.resolve();
    state.qIndex = 0; state.answers = {}; state.typed = false; resetVoice();
    if (window.CapsuleStore) window.CapsuleStore.del("meta", "answers").catch(function () {});
    Object.keys(screens).forEach(function (k) { if (screens[k].reset) screens[k].reset(); });
    done.then(function () { goTo("welcome"); });
  });

  /* ---------- modules ---------- */
  function persistAnswers() { if (window.CapsuleStore) window.CapsuleStore.put("meta", "answers", state.answers).catch(function () {}); }
  var api = { cfg: cfg, next: next, goTo: goTo, reduce: REDUCE, vibrate: vibrate, log: log,
    getAnswers: function () { return state.answers; },
    setAnswer: function (id, text) { state.answers[id] = text; persistAnswers(); },
    getVoice: function () { return resolveVoice(); } };
  if (window.CapsuleReactions) window.CapsuleReactions.wire(api);
  Object.keys(screens).forEach(function (k) { if (screens[k].init) screens[k].init(api); });

  // answers typed before a reload / crash come back
  if (window.CapsuleStore) window.CapsuleStore.get("meta", "answers").then(function (saved) {
    if (saved && typeof saved === "object" && !Object.keys(state.answers).length) { state.answers = saved; }
  }).catch(function () {});

  paintSteps();
  window.__capsule = { goTo: goTo, state: state };
  var pv = new URLSearchParams(location.search).get("preview");
  if (pv && FLOW.indexOf(pv) > 0) jump(pv);
})();
