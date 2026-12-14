/* studio.js — Voice Studio: record through the mic (with consent), or upload a file; listen back; keep a
   preview on this device; download the original or a universal WAV. Nothing is uploaded anywhere. */
(function () {
  "use strict";
  var U = window.AudioUtils;
  var $ = function (s) { return document.querySelector(s); };
  var el = {
    start: $("#rec-start"), pause: $("#rec-pause"), stop: $("#rec-stop"), timer: $("#rec-timer"), meter: $("#meter-fill"),
    recStatus: $("#rec-status"), upStatus: $("#up-status"), pvStatus: $("#pv-status"), file: $("#file-input"), fileLabel: $("#file-label"),
    card: $("#card-preview"), host: $("#studio-player"), compat: $("#compat"),
    mSource: $("#m-source"), mFormat: $("#m-format"), mSize: $("#m-size"), mLength: $("#m-length"),
    dlOrig: $("#dl-original"), dlWav: $("#dl-wav"), discard: $("#discard")
  };
  var S = { stream: null, rec: null, chunks: [], mime: "", ctx: null, raf: 0, tick: 0, accum: 0, segStart: 0, wake: null,
            interrupted: false, current: null, player: null };

  function say(node, msg, kind) { node.textContent = msg || ""; node.className = "status" + (kind ? " " + kind : ""); }

  /* ---------- capability detection ---------- */
  var hasGum = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  var hasMR = typeof MediaRecorder !== "undefined";
  S.mime = U.pickRecorderMime();
  if (!window.isSecureContext) {
    el.start.disabled = true;
    say(el.recStatus, "Microphone recording needs a secure page (https:// or localhost). You can still upload a file below.", "warn");
  } else if (!hasGum || !hasMR) {
    el.start.disabled = true;
    say(el.recStatus, "This browser can't record audio here. Record with your phone's Voice Memos app and upload the file below.", "warn");
  }

  /* ---------- timer / meter / wake lock ---------- */
  function elapsed() { return S.accum + (S.segStart ? performance.now() - S.segStart : 0); }
  function paintTimer() { el.timer.textContent = U.formatTime(elapsed() / 1000); }
  function startMeter(stream) {
    try {
      var AC = window.AudioContext || window.webkitAudioContext; S.ctx = new AC();
      var src = S.ctx.createMediaStreamSource(stream), an = S.ctx.createAnalyser(); an.fftSize = 512; src.connect(an);
      var buf = new Uint8Array(an.fftSize);
      (function loop() {
        an.getByteTimeDomainData(buf); var sum = 0;
        for (var i = 0; i < buf.length; i++) { var v = (buf[i] - 128) / 128; sum += v * v; }
        el.meter.style.width = Math.min(100, Math.sqrt(sum / buf.length) * 320) + "%";
        S.raf = requestAnimationFrame(loop);
      })();
    } catch (e) { /* the meter is a nicety; recording still works */ }
  }
  function stopMeter() {
    if (S.raf) cancelAnimationFrame(S.raf); S.raf = 0; el.meter.style.width = "0";
    if (S.ctx && S.ctx.close) { try { S.ctx.close(); } catch (e) {} } S.ctx = null;
  }
  function lockScreen() { if (navigator.wakeLock && navigator.wakeLock.request) navigator.wakeLock.request("screen").then(function (l) { S.wake = l; }).catch(function () {}); }
  function unlockScreen() { if (S.wake) { S.wake.release().catch(function () {}); S.wake = null; } }
  document.addEventListener("visibilitychange", function () { if (!document.hidden && S.rec && S.rec.state === "recording") lockScreen(); });
  window.addEventListener("beforeunload", function (e) { if (S.rec && S.rec.state !== "inactive") { e.preventDefault(); e.returnValue = ""; } });

  /* ---------- recording ---------- */
  function setRecUI(mode) { // idle | recording | paused
    el.start.hidden = mode !== "idle"; el.pause.hidden = mode === "idle"; el.stop.hidden = mode === "idle";
    el.pause.textContent = mode === "paused" ? "Resume" : "Pause";
    el.file.disabled = mode !== "idle"; el.fileLabel.style.opacity = mode === "idle" ? "" : ".4";
    el.start.innerHTML = "Start recording";
    if (mode === "recording") say(el.recStatus, "", "");
  }
  function gumMessage(e) {
    var n = e && e.name;
    if (n === "NotAllowedError" || n === "SecurityError" || n === "PermissionDeniedError")
      return "Microphone permission was blocked. Tap the lock icon by the address bar, allow the microphone, and try again. Or upload a file instead.";
    if (n === "NotFoundError" || n === "DevicesNotFoundError") return "No microphone was found on this device.";
    if (n === "NotReadableError" || n === "AbortError" || n === "TrackStartError") return "The microphone is busy. Close other apps that might be using it and try again.";
    return "Couldn't start the microphone" + (e && e.message ? " (" + e.message + ")" : "") + ".";
  }
  function startRecording() {
    say(el.recStatus, "Asking for microphone permission…", "");
    el.start.disabled = true;
    navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }).then(function (stream) {
      var rec;
      try { rec = new MediaRecorder(stream, S.mime ? { mimeType: S.mime, audioBitsPerSecond: 128000 } : undefined); }
      catch (e1) { try { rec = new MediaRecorder(stream); } catch (e2) {
        stream.getTracks().forEach(function (t) { t.stop(); });
        el.start.disabled = false; say(el.recStatus, "This browser couldn't start a recorder. Please upload a file instead.", "err"); return; } }
      S.stream = stream; S.rec = rec; S.chunks = []; S.interrupted = false; S.accum = 0;
      rec.ondataavailable = function (e) { if (e.data && e.data.size) S.chunks.push(e.data); };
      rec.onerror = function () { say(el.recStatus, "A recording error occurred. What was captured so far is being kept.", "warn"); S.interrupted = true; try { rec.stop(); } catch (e) {} };
      rec.onstop = finalize;
      stream.getAudioTracks().forEach(function (t) {
        t.addEventListener("ended", function () { // mic unplugged, call came in, permission revoked…
          if (S.rec && S.rec.state !== "inactive") { S.interrupted = true; S.rec.stop(); }
        });
      });
      rec.start(1000); // 1s chunks: if something goes wrong, earlier audio is already safe
      S.segStart = performance.now(); S.tick = setInterval(paintTimer, 200); paintTimer();
      startMeter(stream); lockScreen();
      el.start.disabled = false; setRecUI("recording");
      el.start.innerHTML = '<span class="rec-dot"></span>Recording';
    }).catch(function (e) { el.start.disabled = false; say(el.recStatus, gumMessage(e), "err"); });
  }
  function togglePause() {
    if (!S.rec) return;
    if (S.rec.state === "recording") { S.rec.pause(); S.accum += performance.now() - S.segStart; S.segStart = 0; setRecUI("paused"); say(el.recStatus, "Paused.", ""); }
    else if (S.rec.state === "paused") { S.rec.resume(); S.segStart = performance.now(); setRecUI("recording"); }
  }
  function stopRecording() { if (S.rec && S.rec.state !== "inactive") S.rec.stop(); }
  function finalize() {
    var type = (S.rec && S.rec.mimeType) || S.mime || "audio/webm";
    if (S.segStart) { S.accum += performance.now() - S.segStart; S.segStart = 0; }
    clearInterval(S.tick); paintTimer(); stopMeter(); unlockScreen();
    if (S.stream) S.stream.getTracks().forEach(function (t) { t.stop(); });
    S.stream = null; S.rec = null; setRecUI("idle");
    var blob = new Blob(S.chunks, { type: type }); S.chunks = [];
    if (!blob.size) { say(el.recStatus, "Nothing was captured. Please try again.", "err"); return; }
    say(el.recStatus, S.interrupted ? "The microphone was interrupted. Everything captured up to that point has been kept." : "Recording captured. Listen back below.", S.interrupted ? "warn" : "ok");
    setCurrent(blob, "Recorded here", "recording");
  }
  el.start.addEventListener("click", startRecording);
  el.pause.addEventListener("click", togglePause);
  el.stop.addEventListener("click", stopRecording);

  /* ---------- upload ---------- */
  el.file.addEventListener("change", function () {
    var f = el.file.files && el.file.files[0]; el.file.value = "";
    if (!f) return;
    if (!U.looksLikeAudio(f)) { say(el.upStatus, "That doesn't look like an audio file. Try an MP3, M4A or WAV.", "err"); return; }
    if (f.size > 100 * 1048576) { say(el.upStatus, "That file is over 100 MB. Please choose a shorter recording.", "err"); return; }
    if (f.size === 0) { say(el.upStatus, "That file is empty.", "err"); return; }
    var type = U.baseType(f.type);
    var blob = (type.indexOf("audio/") === 0 || type.indexOf("video/") === 0) ? f : new Blob([f], { type: U.typeForName(f.name) || "audio/mpeg" });
    say(el.upStatus, "Loaded “" + f.name + "”. Listen back below.", "ok");
    setCurrent(blob, "Uploaded file", f.name);
  });

  /* ---------- preview ---------- */
  function compatNote(type) {
    var t = U.baseType(type);
    if (/webm|ogg/.test(t)) return "WebM/Ogg plays in Chrome, Edge, Firefox and recent Safari, but some iPhones may not play it. For every device, use “Download as WAV” (or upload an MP3/M4A).";
    return "This format plays on iPhone, Android and desktop.";
  }
  function setCurrent(blob, source, name, opts) {
    opts = opts || {};
    S.current = { blob: blob, source: source, name: name };
    el.card.hidden = false;
    if (S.player) { S.player.destroy(); S.player = null; }
    el.mSource.textContent = source; el.mFormat.textContent = blob.type || "unknown"; el.mSize.textContent = U.formatBytes(blob.size); el.mLength.textContent = "…";
    el.compat.textContent = compatNote(blob.type);
    say(el.pvStatus, "", "");
    S.player = window.createVoicePlayer(el.host, {
      blob: blob,
      onReady: function (info) { el.mLength.textContent = info.duration ? U.formatTime(info.duration) : "unknown"; },
      onError: function (msg) { say(el.pvStatus, msg + " Try “Download as WAV”, or upload a different file.", "err"); }
    });
    if (!opts.fromSaved) {
      U.saveVoice(blob, { name: name, source: source }).then(function () {
        say(el.pvStatus, "Kept safely on this device. Download it below to use it for her.", "ok");
      }).catch(function () {
        say(el.pvStatus, "Couldn't keep a copy on this device (private browsing?). Please download the file now so it isn't lost.", "warn");
      });
    }
    el.card.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  /* ---------- downloads ---------- */
  function download(blob, filename) {
    var a = document.createElement("a"), u = URL.createObjectURL(blob);
    a.href = u; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(u); }, 15000);
  }
  el.dlOrig.addEventListener("click", function () {
    if (!S.current) return;
    download(S.current.blob, "voice-message." + U.extForType(S.current.blob.type));
    say(el.pvStatus, "Downloaded the original. Put it in assets/audio/ to publish it.", "ok");
  });
  el.dlWav.addEventListener("click", function () {
    if (!S.current) return;
    el.dlWav.disabled = true; say(el.pvStatus, "Preparing a WAV copy…", "");
    U.decodeBuffer(S.current.blob).then(function (buf) {
      download(U.encodeWav(buf), "voice-message.wav");
      say(el.pvStatus, "Downloaded voice-message.wav. It plays on every device.", "ok");
    }).catch(function () {
      say(el.pvStatus, "This browser couldn't convert the file. Download the original instead.", "err");
    }).then(function () { el.dlWav.disabled = false; });
  });
  el.discard.addEventListener("click", function () {
    if (!window.confirm("Remove this audio from this device and start over? (Download it first if you want to keep it.)")) return;
    if (S.player) { S.player.destroy(); S.player = null; }
    S.current = null; el.card.hidden = true; say(el.upStatus, "", ""); say(el.recStatus, "", "");
    U.clearVoice().catch(function () {});
  });

  /* ---------- restore what was kept on this device ---------- */
  U.loadVoice().then(function (rec) {
    if (rec && rec.blob) {
      setCurrent(rec.blob, (rec.source || "Saved earlier") + " (kept on this device)", rec.name || "saved", { fromSaved: true });
      say(el.pvStatus, "Restored from this device.", "ok");
    }
  }).catch(function () {});

  window.__studio = S; // for manual testing
})();
