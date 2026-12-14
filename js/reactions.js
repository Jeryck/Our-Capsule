/* reactions.js — the consent screen, the always-visible recording badge + controls, the optional camera preview,
   and the "your recordings" block on the ending screen. All recording logic lives in recorder.js.
   Rules this file enforces:
     - nothing is requested until she presses one of the buttons on the consent screen;
     - while anything is recording, a badge with the timer is ALWAYS on screen (no hidden recording);
     - she can pause, mute, switch the camera off, or stop at any time. */
(function () {
  "use strict";
  var R = window.ReactionRecorder, U = window.AudioUtils;
  var screens = window.CapsuleScreens = window.CapsuleScreens || {};
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var api, cfg, caps;
  var ticker = 0, panelOpen = false, stopArmed = 0, previewHidden = false, busy = false, urls = [], endTimer = 0, note = "";

  var MODE_TEXT = {
    combined: "Recording this page and your camera, with your voice.",
    camera: "Recording your camera and your voice.",
    audio: "Recording your voice."
  };
  var LABEL = { starting: "Starting…", recording: "Recording", paused: "Paused", interrupted: "Stopped", stopped: "Saved" };

  function log(t, d) { if (api && api.log) api.log(t, d); }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

  /* ---------- plain-language errors ---------- */
  function explain(e, mode) {
    var what = e && e.what, code = e && e.code;
    if (code === "screen-denied") return "Sharing this page was cancelled, so nothing is recording. You can try again, or use just your camera.";
    if (code === "wrong-surface") return "Please choose this browser tab in the share window (not the whole screen or another window), so only this page is recorded.";
    if (code === "denied") return "Access to your " + (what || "camera or microphone") + " was blocked, so nothing is recording. You can allow it from the lock icon in your browser's address bar and try again, or carry on without recording.";
    if (code === "nodevice") return "No " + (what || "camera or microphone") + " was found. You can try another option, or carry on without recording.";
    if (code === "busy") return "Your " + (what || "camera or microphone") + " is being used by another app. Close it and try again, or carry on without recording.";
    if (code === "unsupported") return "This browser can't make that kind of recording. You can try another option, or carry on without recording.";
    return "Recording couldn't start" + (e && e.message ? " (" + e.message + ")" : "") + ". You can try again, or carry on without recording.";
  }

  /* ---------- consent screen ---------- */
  var ui = {};
  function buildConsent() {
    var C = cfg.reactions || {};
    $("#rx-eyebrow").textContent = C.eyebrow || "";
    $("#rx-title").textContent = C.title || "";
    $("#rx-lede").textContent = C.lede || "";
    var ul = $("#rx-points"); ul.textContent = "";
    (C.points || []).forEach(function (p) { ul.appendChild(el("li", "", p)); });

    var combined = $("#rx-combined"), camera = $("#rx-camera"), audio = $("#rx-audio"), skip = $("#rx-skip");
    combined.hidden = !caps.combined; camera.hidden = !caps.camera; audio.hidden = !caps.audio;
    [combined, camera, audio].forEach(function (b) { b.className = "btn ghost"; });
    var main = caps.combined ? combined : caps.camera ? camera : caps.audio ? audio : null;
    if (main) main.className = "btn primary";

    var why = "";
    if (!caps.secure) why = "Recording needs a secure (https) connection, so it isn't available on this page.";
    else if (!caps.gum || !caps.mr) why = "This browser can't record from a camera or microphone, so it isn't available here.";
    var s = $("#rx-status");
    if (why) { s.textContent = why; s.className = "rx-status"; s.hidden = false; }
    else { s.textContent = ""; s.hidden = true; }
    $("#rx-hint").textContent = caps.combined
      ? "On this computer I can record the page together with your camera in one video."
      : caps.camera ? "On this device I can record your camera and voice." : "";
    $("#rx-hint").hidden = !$("#rx-hint").textContent;
  }
  function status(text, kind) {
    var s = $("#rx-status"); s.textContent = text || ""; s.className = "rx-status" + (kind ? " " + kind : ""); s.hidden = !text;
  }
  function setBusy(b) {
    busy = b;
    ["#rx-combined", "#rx-camera", "#rx-audio", "#rx-skip"].forEach(function (id) { $(id).disabled = b; });
  }
  function consentStart(mode) {
    if (busy) return;
    setBusy(true); status(mode === "combined" ? "Choose this tab in the window your browser shows…" : "Waiting for your permission…");
    log("consent_requested", { mode: mode });
    R.start(mode).then(function () {
      setBusy(false); status("");
      log("consent_granted", { mode: mode });
      api.next();
    }, function (e) {
      setBusy(false); status(explain(e, mode), "err");
      log("consent_failed", { mode: mode, code: e && e.code });
    });
  }
  function wireConsent() {
    $("#rx-combined").addEventListener("click", function () { consentStart("combined"); });
    $("#rx-camera").addEventListener("click", function () { consentStart("camera"); });
    $("#rx-audio").addEventListener("click", function () { consentStart("audio"); });
    $("#rx-skip").addEventListener("click", function () { if (busy) return; log("consent_declined"); api.next(); });
  }

  /* ---------- recording badge + controls ---------- */
  function fmt(ms) { return U.formatTime(ms / 1000); }
  function btn(label, act, cls) { var b = el("button", "rx-btn" + (cls ? " " + cls : ""), label); b.type = "button"; b.dataset.act = act; return b; }

  function renderPanel() {
    var st = R.state(), f = R.flags(), mode = R.mode() || R.lastMode(), msg = $("#rec-msg"), box = $("#rec-btns");
    box.textContent = "";
    if (st !== "recording" && st !== "paused" && stopArmed) { clearTimeout(stopArmed); stopArmed = 0; }
    if (st === "recording" || st === "paused" || st === "starting") {
      msg.textContent = (MODE_TEXT[mode] || "Recording.") + (st === "paused" ? " Paused." : "");
      if (st === "starting") return;
      box.appendChild(btn(st === "paused" ? "Resume" : "Pause", st === "paused" ? "resume" : "pause"));
      box.appendChild(btn(f.muted ? "Unmute microphone" : "Mute microphone", "mute", f.muted ? "on" : ""));
      if (mode !== "audio") box.appendChild(btn(f.camOff ? "Turn camera on" : "Turn camera off", "cam", f.camOff ? "on" : ""));
      if (mode === "camera") box.appendChild(btn(previewHidden ? "Show my preview" : "Hide my preview", "preview"));
      box.appendChild(btn(stopArmed ? "Tap again to stop" : "Stop recording", "stop", "danger"));
    } else if (st === "interrupted") {
      var it = R.interrupt() || {};
      msg.textContent = it.which === "screen"
        ? "Sharing this page was stopped. Everything recorded so far is saved."
        : "Your " + (it.which === "microphone" ? "microphone" : "camera") + " stopped working. Everything recorded so far is saved.";
      if (it.canContinue) box.appendChild(btn("Keep recording with my camera", "continue"));
      if (caps.combined && it.which === "screen") box.appendChild(btn("Share this page again", "again-combined"));
      else if (it.which !== "screen") box.appendChild(btn("Try again", "again"));
      box.appendChild(btn("Finish recording", "stop", "danger"));
    } else if (st === "stopped") {
      msg.textContent = "Recording stopped and saved on this device (" + fmt(R.elapsed()) + " in all)." + (note ? " " + note : "");
      if (R.lastMode() && caps[R.lastMode() === "combined" ? "combined" : R.lastMode()]) box.appendChild(btn("Record some more", "again"));
    }
  }
  function showPanel(b) {
    panelOpen = !!b;
    $("#rec-panel").hidden = !panelOpen; $("#rec-pill").setAttribute("aria-expanded", String(panelOpen));
    if (panelOpen) renderPanel();
  }
  function paintBadge() {
    var st = R.state(), root = $("#rec-ui");
    root.hidden = st === "idle"; document.body.classList.toggle("is-rec", st !== "idle");
    root.dataset.state = st;
    $("#rec-label").textContent = LABEL[st] || "";
    $("#rec-time").textContent = fmt(R.elapsed());
  }
  function paintPreview() {
    var st = R.state(), v = $("#sv-video"), box = $("#selfview"), cam = R.cameraStream();
    var show = (st === "recording" || st === "paused") && R.mode() === "camera" && cam && !previewHidden;
    if (show) { if (v.srcObject !== cam) v.srcObject = cam; box.hidden = false; var p = v.play(); if (p && p.catch) p.catch(function () {}); }
    else { box.hidden = true; if (st !== "recording" && st !== "paused") v.srcObject = null; }
    box.classList.toggle("off", R.flags().camOff);
  }
  function onState(s) {
    paintBadge(); paintPreview();
    var st = s.state;
    clearInterval(ticker);
    if (st === "recording" || st === "paused") ticker = setInterval(paintBadge, 500);
    if (st === "interrupted") showPanel(true);
    else if (panelOpen) renderPanel();
    var say = { recording: "Recording started.", paused: "Recording paused.", interrupted: "Recording stopped. Open the recording controls to choose what to do.", stopped: "Recording stopped and saved." }[st];
    if (say) $("#rec-live").textContent = say;
    if (st === "recording" || st === "paused") $("#rec-live").dataset.mode = R.mode();
  }

  function act(name) {
    var again = function (mode) {
      showPanel(false);
      R.start(mode).then(function () { note = ""; log("recording_restarted", { mode: mode }); }, function (e) {
        note = explain(e, mode); showPanel(true); renderPanel();
        $("#rec-msg").textContent = note; // the error is the useful message here
      });
    };
    if (name === "pause") R.pause();
    else if (name === "resume") R.resume();
    else if (name === "mute") R.setMuted(!R.flags().muted);
    else if (name === "cam") R.setCameraOff(!R.flags().camOff);
    else if (name === "preview") { previewHidden = !previewHidden; paintPreview(); renderPanel(); }
    else if (name === "continue") R.continueCameraOnly().catch(function (e) { $("#rec-msg").textContent = explain(e, "camera"); });
    else if (name === "again-combined") again("combined");
    else if (name === "again") again(R.lastMode() === "combined" && caps.combined ? "combined" : R.lastMode() === "audio" ? "audio" : "camera");
    else if (name === "stop") {
      var st = R.state();
      if (st === "recording" || st === "paused") {
        if (!stopArmed) { stopArmed = setTimeout(function () { stopArmed = 0; if (panelOpen) renderPanel(); }, 3500); renderPanel(); return; }
        clearTimeout(stopArmed); stopArmed = 0;
      }
      R.stop().then(function () { showPanel(true); });
    }
    if (name !== "stop") renderPanel();
  }
  function wireBadge() {
    $("#rec-pill").addEventListener("click", function () { showPanel(!panelOpen); });
    $("#rec-btns").addEventListener("click", function (e) { var b = e.target.closest("button[data-act]"); if (b && !b.disabled) act(b.dataset.act); });
    $("#selfview").addEventListener("click", function () { previewHidden = true; paintPreview(); });
    document.addEventListener("keydown", function (e) { if (e.key === "Escape" && panelOpen && R.state() !== "interrupted") showPanel(false); });
    document.addEventListener("click", function (e) {
      if (!panelOpen || R.state() === "interrupted") return;
      if (!document.contains(e.target) || e.target.closest("#rec-ui")) return; // a control that was just re-rendered is not an outside click
      showPanel(false);
    });
    R.on("state", onState);
    R.on("flags", function () { if (panelOpen) renderPanel(); paintPreview(); });
  }

  /* ---------- screens ---------- */
  screens.reactions = {
    available: function () { return !(cfg.reactions && cfg.reactions.enabled === false); },
    init: function (a) { /* set up in boot() below, which needs caps */ },
    enter: function () { setBusy(false); buildConsent(); log("consent_screen_shown", { caps: { combined: caps.combined, camera: caps.camera, audio: caps.audio, mobile: caps.mobile, secure: caps.secure } }); },
    leave: function () {},
    reset: function () {}
  };

  /* ---------- ending: finish up + show what was kept ---------- */
  function revokeUrls() { urls.forEach(function (u) { try { URL.revokeObjectURL(u); } catch (e) {} }); urls = []; }
  function modeName(m) { return m === "combined" ? "This page + your camera" : m === "camera" ? "Camera & voice" : "Voice"; }
  function renderResults() {
    var box = $("#rx-results"), list = $("#rx-list"), sum = R.session();
    revokeUrls(); list.textContent = "";
    var segs = sum.segments.filter(function (s) { return s.complete && s.size > 0; });
    if (!R.hasRecorded()) { box.hidden = true; return; }
    box.hidden = false;
    $("#rx-summary").textContent = segs.length
      ? ((window.CapsuleReview && window.CapsuleReview.submission() && window.CapsuleReview.submission().mode === "drive") ? "Your reactions were sent with the capsule. Here is a copy for you to keep." : "Your reactions are saved on this device. Here is a copy you can keep.")
      : "Nothing was captured in the recording, so there is nothing to keep.";
    segs.forEach(function (s) {
      var li = el("li", "rx-item");
      var info = el("span", "", modeName(s.mode) + " · " + fmt(s.durationMs) + " · " + U.formatBytes(s.size));
      li.appendChild(info);
      R.loadBlob(sum.sid, s.n).then(function (blob) {
        if (!blob) { li.appendChild(el("em", "", " (not found)")); return; }
        var url = URL.createObjectURL(blob); urls.push(url);
        var ext = /mp4/.test(blob.type) ? "mp4" : "webm";
        var a = el("a", "rx-save", "Save a copy"); a.href = url; a.download = "my-reactions-part-" + (s.n + 1) + "." + (s.kind === "audio" ? (/mp4/.test(blob.type) ? "m4a" : "webm") : ext);
        li.appendChild(a);
      });
      list.appendChild(li);
    });
  }
  function finishEnding() {
    $("#rx-finishing").hidden = true;
    renderResults();
  }
  screens.ending = {
    enter: function () {
      var st = R.state();
      clearTimeout(endTimer);
      if (st === "recording" || st === "paused" || st === "starting") {
        // a few quiet seconds to capture her reaction to the final message, then stop on her behalf (she can stop sooner)
        $("#rx-finishing").hidden = false; $("#rx-results").hidden = true;
        var ms = (cfg.reactions && cfg.reactions.stopAfterEndingMs) || 6000;
        endTimer = setTimeout(function () { R.stop().then(finishEnding); }, ms);
      } else {
        finishEnding();
      }
    },
    leave: function () { clearTimeout(endTimer); },
    reset: function () { clearTimeout(endTimer); revokeUrls(); $("#rx-results").hidden = true; $("#rx-finishing").hidden = true; }
  };

  /* ---------- boot ---------- */
  window.CapsuleReactions = {
    // called by app.js when she restarts the experience from the ending
    restart: function () {
      clearTimeout(endTimer);
      return R.stop().then(function () { R.resetSession(); revokeUrls(); previewHidden = false; note = ""; showPanel(false); paintBadge(); paintPreview(); });
    },
    wire: function (a) {
      api = a; cfg = a.cfg; caps = R.capabilities();
      wireConsent(); wireBadge(); paintBadge();
      var fin = $("#rx-finish-now"); if (fin) fin.addEventListener("click", function () { clearTimeout(endTimer); R.stop().then(finishEnding); });
      R.recoverIncomplete().then(function (s) { if (s && s.length) log("recovered_sessions", { count: s.length }); });
    }
  };
})();
