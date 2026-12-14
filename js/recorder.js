/* recorder.js — reaction recording engine (no UI; see reactions.js).

   Modes
     combined : this tab (getDisplayMedia) + camera drawn as a rounded picture-in-picture on a canvas, with
                mic (+ tab audio when the browser offers it) mixed into one track -> ONE synchronized video.
                Desktop Chromium / Edge / Safari / Firefox where the APIs exist. Never on phones.
     camera   : camera + microphone as their own video recording (phones, or when screen capture is declined).
     audio    : microphone only.
   Safety
     - Nothing is requested until start() is called from a consent button click.
     - MediaRecorder timeslice = 1s; every piece is written to IndexedDB as it arrives. A crash/reload loses
       at most ~1s and the next page load can recover the rest (recoverIncomplete()).
     - If the screen share is stopped, or a device disappears, the segment is finalized and kept; the UI then
       decides what to offer (continue with camera only, start again, stop).
   Result: a session = { sid, segments:[{ n, mode, kind, mime, durationMs, size, complete, ... }] }. */
(function () {
  "use strict";
  var Store = window.CapsuleStore, A = window.AudioUtils;
  var C = window.Capsule || { log: function () {}, sessionId: "no-session" };
  var TAU = Math.PI * 2, SESSION_PREFIX = "reaction-session:";

  /* ---------- capabilities ---------- */
  function isMobile() {
    var ua = navigator.userAgent || "";
    if (navigator.userAgentData && navigator.userAgentData.mobile === true) return true;
    if (/Android|iPhone|iPad|iPod|Mobile|CriOS|FxiOS/i.test(ua)) return true;
    if (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) return true; // iPadOS pretending to be a Mac
    return false;
  }
  function isChromium() {
    var b = navigator.userAgentData && navigator.userAgentData.brands;
    if (b) return b.some(function (x) { return /Chromium|Google Chrome|Microsoft Edge/.test(x.brand); });
    return /Chrome\//.test(navigator.userAgent || "");
  }
  function pickVideoMime() {
    if (typeof MediaRecorder === "undefined" || !MediaRecorder.isTypeSupported) return "";
    var list = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm;codecs=h264,opus", "video/webm",
                "video/mp4;codecs=avc1.42E01E,mp4a.40.2", "video/mp4"];
    for (var i = 0; i < list.length; i++) { try { if (MediaRecorder.isTypeSupported(list[i])) return list[i]; } catch (e) {} }
    return "";
  }
  function capabilities() {
    var md = navigator.mediaDevices;
    var secure = !!window.isSecureContext, gum = !!(md && md.getUserMedia), mr = typeof MediaRecorder !== "undefined";
    var display = !!(md && md.getDisplayMedia), cs = typeof HTMLCanvasElement !== "undefined" && typeof HTMLCanvasElement.prototype.captureStream === "function";
    var mobile = isMobile(), base = secure && gum && mr;
    return {
      secure: secure, gum: gum, mr: mr, display: display, canvasStream: cs, mobile: mobile,
      videoMime: pickVideoMime(), audioMime: A.pickRecorderMime(),
      camera: base, audio: base, combined: base && display && cs && !mobile
    };
  }

  /* ---------- errors ---------- */
  function mkErr(code, message, what) { var e = new Error(message); e.code = code; e.what = what || ""; return e; }
  function classify(e, what) {
    var n = e && e.name, msg = (e && e.message) || "";
    if (what === "screen" && (n === "NotAllowedError" || n === "AbortError" || n === "SecurityError")) return mkErr("screen-denied", msg, "screen");
    if (n === "NotAllowedError" || n === "PermissionDeniedError" || n === "SecurityError") return mkErr("denied", msg, what);
    if (n === "NotFoundError" || n === "DevicesNotFoundError" || n === "OverconstrainedError") return mkErr("nodevice", msg, what);
    if (n === "NotReadableError" || n === "TrackStartError" || n === "AbortError") return mkErr("busy", msg, what);
    return mkErr("other", msg || "Something went wrong.", what);
  }

  /* ---------- state ---------- */
  var listeners = {};
  function on(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); }
  function emit(ev, data) { (listeners[ev] || []).forEach(function (f) { try { f(data); } catch (e) {} }); }

  function fresh() {
    return { state: "idle", mode: null, lastMode: null, session: null, seg: null, rec: null, cam: null, display: null, mix: null,
             chunks: [], seq: 0, ac: null, drawTimer: 0, vids: [], doneMs: 0, segStart: 0, segAccum: 0, running: false,
             persist: Promise.resolve(), blobs: {}, flags: { muted: false, camOff: false }, pendingInterrupt: null,
             userStop: false, waiters: [], interrupt: null };
  }
  var S = fresh();
  function setState(st, info) { S.state = st; emit("state", Object.assign({ state: st, mode: S.mode }, info || {})); }

  function segElapsed() { return S.segAccum + (S.running ? performance.now() - S.segStart : 0); }
  function elapsed() { return S.doneMs + (S.seg && !S.seg.endedAt ? segElapsed() : 0); }
  function pad(n, w) { n = String(n); while (n.length < w) n = "0" + n; return n; }
  function chunkKey(sid, n, seq) { return sid + ":" + n + ":" + pad(seq, 6); }
  function chunkPrefix(sid, n) { return sid + ":" + n + ":"; }
  function fileKey(sid, n) { return "reaction:" + sid + ":" + n; }

  function persistMeta() {
    if (!S.session) return Promise.resolve();
    var copy = JSON.parse(JSON.stringify(S.session));
    return Store.put("meta", SESSION_PREFIX + copy.sid, copy).catch(function () {});
  }
  function persistChunk(n, seq, blob) {
    var sid = S.session.sid;
    S.persist = S.persist.then(function () { return Store.put("chunks", chunkKey(sid, n, seq), blob); }).catch(function () { S.session.chunkSaveFailed = true; });
  }

  /* ---------- acquiring devices ---------- */
  function liveCam() { return !!(S.cam && S.cam.getTracks().length && S.cam.getTracks().every(function (t) { return t.readyState === "live"; })); }
  function stopStream(s) { if (s) s.getTracks().forEach(function (t) { try { t.stop(); } catch (e) {} }); }

  function acquireCam(withVideo) {
    stopStream(S.cam); S.cam = null;
    return navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: withVideo ? { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } } : false
    }).then(function (s) { S.cam = s; applyFlags(); }, function (e) { throw classify(e, withVideo ? "camera" : "microphone"); });
  }
  function acquireCombined() {
    stopStream(S.cam); S.cam = null; stopStream(S.display); S.display = null;
    // getDisplayMedia needs the user's click, so it goes FIRST (before the camera permission prompt).
    var opts = isChromium()
      ? { video: { displaySurface: "browser", frameRate: { ideal: 24, max: 30 } }, audio: true, preferCurrentTab: true,
          selfBrowserSurface: "include", surfaceSwitching: "exclude", systemAudio: "exclude" }
      : { video: true };
    return navigator.mediaDevices.getDisplayMedia(opts).then(function (display) {
      var vt = display.getVideoTracks()[0], surface = (vt && vt.getSettings && vt.getSettings().displaySurface) || "";
      if (surface === "monitor" || surface === "window") { // privacy: never record the whole screen or other apps
        stopStream(display);
        throw mkErr("wrong-surface", "The whole screen or a window was shared.", "screen");
      }
      S.display = display; S.session.surface = surface || "unknown";
      return acquireCam(true).catch(function (e) { stopStream(S.display); S.display = null; throw e; });
    }, function (e) { throw classify(e, "screen"); });
  }

  /* ---------- composite (screen + rounded camera PiP + mixed audio) ---------- */
  function mkVideo(stream) {
    var v = document.createElement("video");
    v.muted = true; v.playsInline = true; v.autoplay = true; v.srcObject = stream;
    v.style.cssText = "position:fixed;left:-9999px;top:0;width:2px;height:2px;opacity:0;pointer-events:none";
    document.body.appendChild(v);
    var p = v.play(); if (p && p.catch) p.catch(function () {});
    S.vids.push(v);
    return v;
  }
  function ready(v) {
    return new Promise(function (res) {
      if (v.readyState >= 2 && v.videoWidth) return res();
      var done = false; function ok() { if (!done) { done = true; res(); } }
      v.addEventListener("loadeddata", ok, { once: true }); setTimeout(ok, 2500);
    });
  }
  function buildComposite() {
    var dt = S.display.getVideoTracks()[0], st = (dt.getSettings && dt.getSettings()) || {};
    var vw = st.width || 1280, vh = st.height || 720, sc = Math.min(1, 1280 / vw, 720 / vh);
    var W = Math.max(2, Math.round(vw * sc / 2) * 2), H = Math.max(2, Math.round(vh * sc / 2) * 2);
    var canvas = document.createElement("canvas"); canvas.width = W; canvas.height = H;
    var ctx = canvas.getContext("2d");
    var sv = mkVideo(new MediaStream([dt])), cv = mkVideo(new MediaStream(S.cam.getVideoTracks()));
    function draw() {
      ctx.fillStyle = "#05081a"; ctx.fillRect(0, 0, W, H);
      var sw = sv.videoWidth, sh = sv.videoHeight;
      if (sw && sh) { var s = Math.min(W / sw, H / sh), dw = sw * s, dh = sh * s; ctx.drawImage(sv, (W - dw) / 2, (H - dh) / 2, dw, dh); }
      var cw = cv.videoWidth, ch = cv.videoHeight;
      if (cw && ch) {
        var D = Math.round(H * 0.27), m = Math.round(H * 0.035), cx = W - m - D / 2, cy = H - m - D / 2, side = Math.min(cw, ch);
        ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, D / 2, 0, TAU); ctx.closePath(); ctx.clip();
        ctx.drawImage(cv, (cw - side) / 2, (ch - side) / 2, side, side, cx - D / 2, cy - D / 2, D, D);
        ctx.restore();
        ctx.beginPath(); ctx.arc(cx, cy, D / 2, 0, TAU); ctx.lineWidth = Math.max(2, Math.round(H * 0.006)); ctx.strokeStyle = "rgba(231,194,122,.9)"; ctx.stroke();
      }
    }
    return Promise.all([ready(sv), ready(cv)]).then(function () {
      draw();
      S.drawTimer = setInterval(draw, 1000 / 24); // setInterval (not rAF) so it keeps ticking if the tab is backgrounded
      var out = canvas.captureStream(24);
      // audio: microphone, plus the tab's own sound (the voice message) when the browser provided it
      var AC = window.AudioContext || window.webkitAudioContext;
      if (AC) {
        S.ac = new AC(); if (S.ac.state === "suspended") S.ac.resume();
        var dest = S.ac.createMediaStreamDestination();
        if (S.cam.getAudioTracks().length) S.ac.createMediaStreamSource(new MediaStream(S.cam.getAudioTracks())).connect(dest);
        if (S.display.getAudioTracks().length) S.ac.createMediaStreamSource(new MediaStream(S.display.getAudioTracks())).connect(dest);
        dest.stream.getAudioTracks().forEach(function (t) { out.addTrack(t); });
      } else {
        S.cam.getAudioTracks().forEach(function (t) { out.addTrack(t); });
      }
      S.mix = out;
      return out;
    });
  }
  function stopSegmentMedia() {
    clearInterval(S.drawTimer); S.drawTimer = 0;
    S.vids.forEach(function (v) { try { v.pause(); v.srcObject = null; v.remove(); } catch (e) {} }); S.vids = [];
    if (S.ac) { try { S.ac.close(); } catch (e) {} S.ac = null; }
    if (S.mix) { S.mix.getTracks().forEach(function (t) { try { t.stop(); } catch (e) {} }); S.mix = null; }
  }
  function releaseAll() { stopSegmentMedia(); stopStream(S.display); S.display = null; stopStream(S.cam); S.cam = null; }

  /* ---------- segments ---------- */
  function beginSegment(mode, caps) {
    var kind = mode === "audio" ? "audio" : "video";
    var streamP = mode === "combined" ? buildComposite() : Promise.resolve(S.cam);
    return streamP.then(function (stream) {
      var mime = kind === "video" ? caps.videoMime : caps.audioMime, rec;
      var opts = {};
      if (mime) opts.mimeType = mime;
      if (kind === "video") opts.videoBitsPerSecond = mode === "combined" ? 1500000 : 1000000;
      opts.audioBitsPerSecond = 96000;
      try { rec = new MediaRecorder(stream, opts); }
      catch (e1) { try { rec = new MediaRecorder(stream); } catch (e2) { stopSegmentMedia(); throw mkErr("unsupported", "This browser couldn't start a recorder.", ""); } }

      var seg = { n: S.session.segments.length, mode: mode, kind: kind, mime: rec.mimeType || mime || "", startedAt: Date.now(), endedAt: null,
                  durationMs: 0, size: 0, complete: false };
      S.session.segments.push(seg);
      S.session.devices = { camera: mode !== "audio", mic: true, screen: mode === "combined" };
      S.seg = seg; S.rec = rec; S.chunks = []; S.seq = 0; S.segAccum = 0; S.mode = mode; S.lastMode = mode;

      rec.ondataavailable = function (e) { if (e.data && e.data.size) { S.chunks.push(e.data); persistChunk(seg.n, S.seq++, e.data); } };
      rec.onerror = function () { if (S.rec === rec && !S.pendingInterrupt) { S.pendingInterrupt = "recorder"; try { rec.stop(); } catch (e) {} } };
      rec.onstop = function () { onSegmentStop(); };
      watchTracks(seg);

      rec.start(1000);
      S.segStart = performance.now(); S.running = true;
      C.recClock = elapsed;
      persistMeta();
      C.log("recording_start", { mode: mode, mime: seg.mime, segment: seg.n });
      setState("recording");
    });
  }
  function watchTracks(seg) {
    function h(which) { return function () { if (S.seg === seg && S.rec && S.rec.state !== "inactive" && !S.userStop) interrupt(which); }; }
    if (S.display) S.display.getVideoTracks().forEach(function (t) { t.addEventListener("ended", h("screen")); });
    if (S.cam) S.cam.getTracks().forEach(function (t) { t.addEventListener("ended", h(t.kind === "video" ? "camera" : "microphone")); });
  }
  function interrupt(which) {
    if (S.pendingInterrupt) return;
    S.pendingInterrupt = which;
    C.log("recording_interrupted", { which: which });
    try { S.rec.stop(); } catch (e) { onSegmentStop(); }
  }

  function onSegmentStop() {
    var seg = S.seg, sid = S.session.sid;
    if (!seg || seg.endedAt) return;
    if (S.running) { S.segAccum += performance.now() - S.segStart; S.running = false; }
    seg.durationMs = Math.round(S.segAccum); seg.endedAt = Date.now(); S.doneMs += seg.durationMs;
    var type = seg.mime || (S.chunks[0] && S.chunks[0].type) || (seg.kind === "video" ? "video/webm" : "audio/webm");
    var blob = new Blob(S.chunks, { type: type }); S.chunks = [];
    seg.size = blob.size; if (blob.size) S.blobs[seg.n] = blob; else seg.empty = true;
    stopSegmentMedia();
    var pi = S.pendingInterrupt; S.pendingInterrupt = null;
    S.rec = null;

    var save = blob.size
      ? S.persist.then(function () { return Store.put("files", fileKey(sid, seg.n), blob); })
          .then(function () { return Store.delRange("chunks", chunkPrefix(sid, seg.n)); })
          .catch(function (e) { seg.saveError = String((e && e.message) || e); })
      : Promise.resolve();
    return save.then(function () { seg.complete = true; return persistMeta(); }).then(function () {
      C.log("recording_segment_end", { segment: seg.n, mode: seg.mode, durationMs: seg.durationMs, size: seg.size, by: pi || (S.userStop ? "user" : "stop") });
      if (pi && !S.userStop) {
        stopStream(S.display); S.display = null;
        var canContinue = pi === "screen" && liveCam();
        if (!canContinue) { stopStream(S.cam); S.cam = null; }
        S.interrupt = { which: pi, canContinue: canContinue };
        C.recClock = null;
        setState("interrupted", S.interrupt);
      } else {
        releaseAll(); C.recClock = null; S.userStop = false;
        setState("stopped");
        var w = S.waiters; S.waiters = []; w.forEach(function (f) { f(summary()); });
      }
    });
  }

  /* ---------- public actions ---------- */
  function start(mode) {
    if (["idle", "stopped", "interrupted"].indexOf(S.state) < 0) return Promise.reject(mkErr("other", "Recording is already in progress."));
    var caps = capabilities();
    if (!caps[mode === "audio" ? "audio" : mode === "camera" ? "camera" : "combined"]) return Promise.reject(mkErr("unsupported", "This browser can't do that kind of recording.", ""));
    S.userStop = false; S.interrupt = null;
    if (!S.session) S.session = { sid: C.sessionId, startedAt: Date.now(), firstMode: mode, segments: [], devices: {} };
    setState("starting");
    var acquire = mode === "combined" ? acquireCombined() : acquireCam(mode !== "audio");
    return acquire.then(function () { return beginSegment(mode, caps); }).then(function () { return summary(); }).catch(function (e) {
      releaseAll(); S.mode = null;
      setState(S.session && S.session.segments.length ? "stopped" : "idle");
      throw e;
    });
  }
  // after the screen share ended: keep going with the camera that is still on (a NEW segment, so nothing is lost)
  function continueCameraOnly() {
    if (S.state !== "interrupted" || !liveCam()) return Promise.reject(mkErr("other", "The camera is no longer available.", "camera"));
    S.interrupt = null; setState("starting");
    return beginSegment("camera", capabilities()).then(function () { return summary(); }).catch(function (e) { releaseAll(); setState("stopped"); throw e; });
  }
  function pause() {
    if (S.state !== "recording" || !S.rec) return;
    try { S.rec.pause(); } catch (e) { return; }
    S.segAccum += performance.now() - S.segStart; S.running = false;
    C.log("recording_pause"); setState("paused");
  }
  function resume() {
    if (S.state !== "paused" || !S.rec) return;
    try { S.rec.resume(); } catch (e) { return; }
    S.segStart = performance.now(); S.running = true;
    C.log("recording_resume"); setState("recording");
  }
  function stop() {
    return new Promise(function (resolve) {
      var st = S.state;
      if ((st === "recording" || st === "paused") && S.rec) {
        S.userStop = true; S.waiters.push(resolve);
        C.log("recording_stop_by_user");
        try { S.rec.stop(); } catch (e) { onSegmentStop(); }
      } else if (st === "interrupted") {
        releaseAll(); S.interrupt = null; C.recClock = null; setState("stopped"); resolve(summary());
      } else resolve(summary());
    });
  }
  function applyFlags() {
    if (!S.cam) return;
    S.cam.getAudioTracks().forEach(function (t) { t.enabled = !S.flags.muted; });
    S.cam.getVideoTracks().forEach(function (t) { t.enabled = !S.flags.camOff; });
  }
  function setMuted(b) { S.flags.muted = !!b; applyFlags(); C.log("mic_" + (b ? "muted" : "unmuted")); emit("flags", S.flags); }
  function setCameraOff(b) { S.flags.camOff = !!b; applyFlags(); C.log("camera_" + (b ? "off" : "on")); emit("flags", S.flags); }

  /* ---------- results / recovery ---------- */
  function summary() {
    return { sid: S.session ? S.session.sid : null, totalMs: elapsed(), segments: S.session ? JSON.parse(JSON.stringify(S.session.segments)) : [] };
  }
  function loadBlob(sid, n) {
    if (S.session && S.session.sid === sid && S.blobs[n]) return Promise.resolve(S.blobs[n]);
    return Store.get("files", fileKey(sid, n)).then(function (b) { return b || null; }).catch(function () { return null; });
  }
  function listSessions() {
    return Store.range("meta", SESSION_PREFIX).then(function (rows) { return rows.map(function (r) { return r.value; }).filter(Boolean); }).catch(function () { return []; });
  }
  // Called once at page load: turn any recording that was cut off (crash, closed tab) into a finished segment.
  function recoverIncomplete() {
    return listSessions().then(function (sessions) {
      var jobs = [];
      sessions.forEach(function (s) {
        var segJobs = [];
        (s.segments || []).forEach(function (seg) {
          if (seg.complete) return;
          segJobs.push(Store.range("chunks", chunkPrefix(s.sid, seg.n)).then(function (rows) {
            var parts = rows.map(function (r) { return r.value; });
            seg.complete = true; seg.recovered = true; seg.endedAt = seg.endedAt || Date.now();
            if (!parts.length) { seg.empty = true; return; }
            var blob = new Blob(parts, { type: seg.mime || parts[0].type });
            seg.size = blob.size; seg.durationMs = seg.durationMs || parts.length * 1000;
            return Store.put("files", fileKey(s.sid, seg.n), blob).then(function () { return Store.delRange("chunks", chunkPrefix(s.sid, seg.n)); });
          }));
        });
        // write the session record only AFTER every segment has been rebuilt (the objects are mutated asynchronously)
        if (segJobs.length) jobs.push(Promise.all(segJobs).then(function () { return Store.put("meta", SESSION_PREFIX + s.sid, s); }));
      });
      return Promise.all(jobs).then(function () { return sessions; });
    }).catch(function () { return []; });
  }
  function resetSession() { if (S.state === "idle" || S.state === "stopped" || S.state === "interrupted") { releaseAll(); S = fresh(); C.recClock = null; emit("state", { state: "idle", mode: null }); } }

  window.addEventListener("pagehide", function () { try { if (S.rec && S.rec.state !== "inactive") S.rec.requestData(); } catch (e) {} });

  window.ReactionRecorder = {
    capabilities: capabilities, start: start, continueCameraOnly: continueCameraOnly, pause: pause, resume: resume, stop: stop,
    setMuted: setMuted, setCameraOff: setCameraOff, on: on, resetSession: resetSession,
    state: function () { return S.state; }, mode: function () { return S.mode; }, lastMode: function () { return S.lastMode; },
    elapsed: elapsed, flags: function () { return { muted: S.flags.muted, camOff: S.flags.camOff }; },
    cameraStream: function () { return S.cam; }, interrupt: function () { return S.interrupt; },
    hasRecorded: function () { return !!(S.session && S.session.segments.length); },
    session: summary, loadBlob: loadBlob, listSessions: listSessions, recoverIncomplete: recoverIncomplete
  };
})();
