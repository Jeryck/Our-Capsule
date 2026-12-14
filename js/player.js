/* player.js — elegant voice player: waveform, play / pause / replay, drag-to-seek, glow while playing.
   window.createVoicePlayer(hostElement, { blob, onReady, onEnded, onError }) -> controller */
(function () {
  "use strict";
  var U = window.AudioUtils;
  var ICON = {
    play: '<svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" fill="currentColor"/></svg>',
    pause: '<svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true"><rect x="6.5" y="5" width="4" height="14" rx="1.2" fill="currentColor"/><rect x="13.5" y="5" width="4" height="14" rx="1.2" fill="currentColor"/></svg>',
    replay: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>'
  };
  var BARS = 200;

  function pseudoPeaks(n) {
    var out = new Float32Array(n), seed = 7;
    for (var i = 0; i < n; i++) {
      seed = (seed * 16807) % 2147483647;
      out[i] = Math.min(1, 0.22 + 0.5 * Math.abs(Math.sin(i * 0.19) * Math.sin(i * 0.053 + 1.3)) + 0.2 * (seed / 2147483647));
    }
    return out;
  }

  window.createVoicePlayer = function (host, opts) {
    opts = opts || {};
    var root = document.createElement("div");
    root.className = "vp";
    root.innerHTML =
      '<canvas class="vp-wave" tabindex="0" role="slider" aria-label="Seek through the voice message" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"></canvas>' +
      '<div class="vp-times"><span class="vp-cur">0:00</span><span class="vp-dur">–:––</span></div>' +
      '<div class="vp-controls">' +
        '<button type="button" class="vp-replay" aria-label="Replay from the beginning">' + ICON.replay + '</button>' +
        '<button type="button" class="vp-play" aria-label="Play">' + ICON.play + '</button>' +
        '<span class="vp-spacer" aria-hidden="true"></span>' +
      '</div>' +
      '<p class="vp-status" role="status" aria-live="polite"></p>';
    host.appendChild(root);

    var canvas = root.querySelector(".vp-wave"), ctx = canvas.getContext("2d");
    var btnPlay = root.querySelector(".vp-play"), btnReplay = root.querySelector(".vp-replay");
    var lblCur = root.querySelector(".vp-cur"), lblDur = root.querySelector(".vp-dur"), status = root.querySelector(".vp-status");

    var peaks = new Float32Array(BARS).fill(0.12);
    var decodedDur = 0, playing = false, ended = false, destroyed = false, raf = 0, readyFired = false, errorFired = false, decodeFailed = false;
    var dragging = false, ro = null;

    var audio = new Audio();
    audio.preload = "auto";
    var url = URL.createObjectURL(opts.blob);
    audio.src = url;

    function dur() { var d = audio.duration; return (isFinite(d) && d > 0) ? d : (decodedDur || 0); }
    function cur() { return audio.currentTime || 0; }
    function ratio() { var d = dur(); return d ? Math.max(0, Math.min(1, cur() / d)) : 0; }
    function say(msg) { status.textContent = msg || ""; }

    /* ---------- drawing ---------- */
    function draw(t) {
      var w = canvas.clientWidth, h = canvas.clientHeight; if (!w || !h) return;
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
      var bw = 3, gap = 3, step = bw + gap, n = Math.max(8, Math.floor((w + gap) / step));
      var x0 = (w - (n * step - gap)) / 2, mid = h / 2, prog = ended ? 1 : ratio();
      for (var i = 0; i < n; i++) {
        var amp = peaks[Math.min(peaks.length - 1, Math.floor(i / n * peaks.length))];
        var bh = Math.max(3, amp * (h - 8)), frac = (i + 0.5) / n, played = frac <= prog;
        if (playing && t) { var d = Math.abs(frac - prog); if (d < 0.04) bh *= 1 + ((0.04 - d) / 0.04) * 0.2 * Math.sin(t / 110); }
        ctx.fillStyle = played ? "#f6dfa8" : "rgba(244,236,208,.30)";
        ctx.shadowColor = played ? "rgba(231,194,122,.9)" : "transparent"; ctx.shadowBlur = played ? 9 : 0;
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(x0 + i * step, mid - bh / 2, bw, bh, bw / 2); else ctx.rect(x0 + i * step, mid - bh / 2, bw, bh);
        ctx.fill();
      }
      ctx.shadowBlur = 0;
    }
    function loop(t) { draw(t); updateTimes(); raf = requestAnimationFrame(loop); }
    function startLoop() { if (!raf) raf = requestAnimationFrame(loop); }
    function stopLoop() { if (raf) { cancelAnimationFrame(raf); raf = 0; } }

    function updateTimes() {
      lblCur.textContent = U.formatTime(cur());
      var d = dur(); lblDur.textContent = d ? U.formatTime(d) : "–:––";
      canvas.setAttribute("aria-valuenow", String(Math.round(ratio() * 100)));
      canvas.setAttribute("aria-valuetext", U.formatTime(cur()) + (d ? " of " + U.formatTime(d) : ""));
    }
    function setPlayingUI() {
      root.classList.toggle("playing", playing); root.classList.toggle("ended", ended);
      btnPlay.innerHTML = playing ? ICON.pause : ICON.play;
      btnPlay.setAttribute("aria-label", playing ? "Pause" : (ended ? "Play again" : "Play"));
    }
    function refresh() { updateTimes(); draw(); }

    /* ---------- errors / ready ---------- */
    function fail(msg) {
      say(msg);
      if (!errorFired) { errorFired = true; if (opts.onError) opts.onError(msg); }
    }
    var FORMAT_MSG = "This device can't play this audio format. Try an MP3 or M4A file.";
    function ready(decoded) {
      if (readyFired) return; readyFired = true;
      if (opts.onReady) opts.onReady({ duration: dur(), decoded: decoded });
    }

    /* ---------- controls ---------- */
    function play() {
      if (ended || (dur() && cur() >= dur() - 0.05)) { audio.currentTime = 0; ended = false; }
      var p = audio.play();
      if (p && p.catch) p.catch(function (err) {
        if (!err) return;
        if (err.name === "NotAllowedError") say("Tap play to start.");
        else if (err.name === "NotSupportedError") fail(FORMAT_MSG);
        else if (err.name !== "AbortError") say("Couldn't start playback. Please tap play again.");
      });
    }
    function pause() { audio.pause(); }
    function restart() { audio.currentTime = 0; ended = false; refresh(); play(); }
    btnPlay.addEventListener("click", function () { say(""); playing ? pause() : play(); });
    btnReplay.addEventListener("click", function () { say(""); restart(); });

    /* seeking (pointer drag + keyboard) */
    function seekTo(clientX) {
      var d = dur(); if (!d) return;
      var r = canvas.getBoundingClientRect(), f = Math.max(0, Math.min(1, (clientX - r.left) / r.width));
      audio.currentTime = f * d; ended = false; setPlayingUI(); refresh();
    }
    canvas.addEventListener("pointerdown", function (e) { dragging = true; try { canvas.setPointerCapture(e.pointerId); } catch (x) {} seekTo(e.clientX); });
    canvas.addEventListener("pointermove", function (e) { if (dragging) seekTo(e.clientX); });
    function endDrag() { dragging = false; }
    canvas.addEventListener("pointerup", endDrag); canvas.addEventListener("pointercancel", endDrag);
    canvas.addEventListener("keydown", function (e) {
      var d = dur(), k = e.key; if (!d) return;
      if (k === "ArrowRight") audio.currentTime = Math.min(d, cur() + 5);
      else if (k === "ArrowLeft") audio.currentTime = Math.max(0, cur() - 5);
      else if (k === "Home") audio.currentTime = 0;
      else if (k === "End") audio.currentTime = Math.max(0, d - 0.25);
      else return;
      e.preventDefault(); ended = false; setPlayingUI(); refresh();
    });

    /* ---------- audio events ---------- */
    audio.addEventListener("play", function () { playing = true; ended = false; setPlayingUI(); startLoop(); if (opts.onPlay) opts.onPlay(); });
    audio.addEventListener("pause", function () { playing = false; setPlayingUI(); stopLoop(); refresh(); if (!audio.ended && opts.onPause) opts.onPause(); });
    audio.addEventListener("ended", function () {
      playing = false; ended = true; setPlayingUI(); stopLoop(); refresh();
      if (opts.onEnded) opts.onEnded();
    });
    audio.addEventListener("timeupdate", function () { if (!playing) refresh(); });
    audio.addEventListener("durationchange", refresh);
    audio.addEventListener("loadedmetadata", function () {
      // MediaRecorder WebM files report Infinity: force the browser to compute the real length.
      if (audio.duration === Infinity && !decodedDur) {
        var fix = function () { audio.removeEventListener("timeupdate", fix); audio.currentTime = 0; refresh(); };
        audio.addEventListener("timeupdate", fix); audio.currentTime = 1e101;
      }
      refresh();
      if (decodeFailed) ready(false);
    });
    audio.addEventListener("error", function () {
      var code = audio.error && audio.error.code;
      fail(code === 4 || code === 3 ? FORMAT_MSG : "Something went wrong loading the audio.");
    });

    /* ---------- waveform data ---------- */
    U.decodePeaks(opts.blob, BARS).then(function (r) {
      if (destroyed) return; peaks = r.peaks; decodedDur = r.duration; refresh(); ready(true);
    }).catch(function () {
      if (destroyed) return; decodeFailed = true; peaks = pseudoPeaks(BARS); refresh();
      if (audio.readyState >= 1) ready(false);
    });

    if (window.ResizeObserver) { ro = new ResizeObserver(function () { draw(); }); ro.observe(canvas); }
    else window.addEventListener("resize", draw);
    setPlayingUI(); refresh();

    return {
      el: root, audio: audio, play: play, pause: pause, restart: restart,
      getDuration: dur, isEnded: function () { return ended; },
      focusPlay: function () { btnPlay.focus({ preventScroll: true }); },
      destroy: function () {
        destroyed = true; stopLoop(); try { audio.pause(); } catch (e) {}
        audio.removeAttribute("src"); try { audio.load(); } catch (e) {}
        URL.revokeObjectURL(url);
        if (ro) ro.disconnect(); else window.removeEventListener("resize", draw);
        if (root.parentNode) root.parentNode.removeChild(root);
      }
    };
  };
})();
