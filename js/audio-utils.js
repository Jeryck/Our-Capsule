/* audio-utils.js — shared helpers for the voice message (used by the main page and the Voice Studio).
   - a "preview" slot (via store.js) so a recording/upload survives page reloads on THIS device
   - recorder mime detection (never assumes MP4/WebM is available)
   - waveform peak extraction + WAV export (WAV plays everywhere) */
(function () {
  "use strict";

  /* ---------- device-local preview slot (uses the shared store in store.js) ---------- */
  var KEY = "voice-preview";
  function saveVoice(blob, meta) {
    meta = meta || {};
    return window.CapsuleStore.put("files", KEY, { blob: blob, type: blob.type, name: meta.name || "", source: meta.source || "", savedAt: Date.now() });
  }
  function loadVoice() { return window.CapsuleStore.get("files", KEY); }
  function clearVoice() { return window.CapsuleStore.del("files", KEY); }

  /* ---------- types ---------- */
  var EXT = { "audio/mpeg": "mp3", "audio/mp3": "mp3", "audio/mp4": "m4a", "audio/x-m4a": "m4a", "audio/m4a": "m4a", "audio/aac": "aac",
    "audio/wav": "wav", "audio/x-wav": "wav", "audio/wave": "wav", "audio/webm": "webm", "audio/ogg": "ogg", "video/mp4": "m4a",
    "video/webm": "webm", "audio/flac": "flac", "audio/x-caf": "caf" };
  var TYPE_BY_EXT = { mp3: "audio/mpeg", m4a: "audio/mp4", mp4: "audio/mp4", aac: "audio/aac", wav: "audio/wav", ogg: "audio/ogg",
    oga: "audio/ogg", opus: "audio/ogg", webm: "audio/webm", flac: "audio/flac", caf: "audio/x-caf" };
  function baseType(t) { return (t || "").toLowerCase().split(";")[0].trim(); }
  function extForType(t) { return EXT[baseType(t)] || "audio"; }
  function typeForName(n) { var m = /\.([a-z0-9]+)$/i.exec(n || ""); return m ? (TYPE_BY_EXT[m[1].toLowerCase()] || "") : ""; }
  function looksLikeAudio(file) {
    var t = baseType(file.type);
    return t.indexOf("audio/") === 0 || t === "video/mp4" || t === "video/webm" || !!typeForName(file.name);
  }

  function pickRecorderMime() {
    if (typeof MediaRecorder === "undefined" || !MediaRecorder.isTypeSupported) return "";
    var list = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4;codecs=mp4a.40.2", "audio/mp4", "audio/ogg;codecs=opus", "audio/aac"];
    for (var i = 0; i < list.length; i++) { try { if (MediaRecorder.isTypeSupported(list[i])) return list[i]; } catch (e) {} }
    return "";
  }

  /* ---------- decoding ---------- */
  function readArrayBuffer(blob) {
    if (blob.arrayBuffer) return blob.arrayBuffer();
    return new Promise(function (res, rej) {
      var fr = new FileReader(); fr.onload = function () { res(fr.result); }; fr.onerror = function () { rej(fr.error); }; fr.readAsArrayBuffer(blob);
    });
  }
  function decodeBuffer(blob) {
    return readArrayBuffer(blob).then(function (ab) {
      var Off = window.OfflineAudioContext || window.webkitOfflineAudioContext, ctx;
      try { ctx = Off ? new Off(1, 1, 44100) : new (window.AudioContext || window.webkitAudioContext)(); }
      catch (e) { return Promise.reject(e); }
      return new Promise(function (res, rej) {
        var p = ctx.decodeAudioData(ab, res, rej);
        if (p && p.then) p.then(res, rej);
      }).then(function (buf) { if (!Off && ctx.close) ctx.close(); return buf; });
    });
  }
  function peaksFromBuffer(buf, bars) {
    var ch = buf.numberOfChannels, len = buf.length, size = Math.max(1, Math.floor(len / bars)), stride = Math.max(1, Math.floor(size / 200));
    var out = new Float32Array(bars), data = [], max = 0, c, i, j;
    for (c = 0; c < ch; c++) data.push(buf.getChannelData(c));
    for (i = 0; i < bars; i++) {
      var s = i * size, e = Math.min(len, s + size), m = 0;
      for (j = s; j < e; j += stride) for (c = 0; c < ch; c++) { var v = Math.abs(data[c][j]); if (v > m) m = v; }
      out[i] = m; if (m > max) max = m;
    }
    if (max > 0) for (i = 0; i < bars; i++) out[i] = Math.pow(out[i] / max, 0.75);
    return out;
  }
  function decodePeaks(blob, bars) {
    return decodeBuffer(blob).then(function (buf) { return { peaks: peaksFromBuffer(buf, bars || 200), duration: buf.duration }; });
  }

  /* ---------- WAV export (16-bit PCM) ---------- */
  function encodeWav(buf) {
    var ch = buf.numberOfChannels, len = buf.length, rate = buf.sampleRate, bytes = len * ch * 2;
    var ab = new ArrayBuffer(44 + bytes), v = new DataView(ab);
    function str(o, s) { for (var i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); }
    str(0, "RIFF"); v.setUint32(4, 36 + bytes, true); str(8, "WAVE"); str(12, "fmt "); v.setUint32(16, 16, true);
    v.setUint16(20, 1, true); v.setUint16(22, ch, true); v.setUint32(24, rate, true); v.setUint32(28, rate * ch * 2, true);
    v.setUint16(32, ch * 2, true); v.setUint16(34, 16, true); str(36, "data"); v.setUint32(40, bytes, true);
    var data = [], c, i, o = 44;
    for (c = 0; c < ch; c++) data.push(buf.getChannelData(c));
    for (i = 0; i < len; i++) for (c = 0; c < ch; c++) {
      var x = Math.max(-1, Math.min(1, data[c][i])); v.setInt16(o, x < 0 ? x * 0x8000 : x * 0x7fff, true); o += 2;
    }
    return new Blob([ab], { type: "audio/wav" });
  }

  /* ---------- formatting ---------- */
  function formatTime(s) {
    if (!isFinite(s) || s < 0) return "–:––";
    s = Math.floor(s); var m = Math.floor(s / 60), r = s % 60; return m + ":" + (r < 10 ? "0" : "") + r;
  }
  function formatBytes(n) { return n < 1048576 ? Math.max(1, Math.round(n / 1024)) + " KB" : (n / 1048576).toFixed(1) + " MB"; }

  window.AudioUtils = {
    saveVoice: saveVoice, loadVoice: loadVoice, clearVoice: clearVoice,
    extForType: extForType, typeForName: typeForName, baseType: baseType, looksLikeAudio: looksLikeAudio,
    pickRecorderMime: pickRecorderMime, decodeBuffer: decodeBuffer, decodePeaks: decodePeaks, encodeWav: encodeWav,
    formatTime: formatTime, formatBytes: formatBytes
  };
})();
