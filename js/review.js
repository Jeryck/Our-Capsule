/* review.js — the "one last look" screen, sealing (upload → verify → lock) and the sealed state.
   What "sealed" means here:
     1. the server (backend/Code.gs) refuses every further write for that archive — this is the real lock;
     2. this page also remembers it (local record) and turns its own inputs off, so she can't even try.
   The ending message is only shown after the server confirms every file was uploaded and verified
   (or, when no backend is configured, after the capsule was saved on this device — and the page says so). */
(function () {
  "use strict";
  var R = window.ReactionRecorder, U = window.AudioUtils, A = window.CapsuleArchive, Store = window.CapsuleStore;
  var screens = window.CapsuleScreens = window.CapsuleScreens || {};
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var api, cfg, RV, B, uploader = null;
  var sub = null, token = null, frozen = null, busy = false, prepared = null, prepEpoch = 0, urls = [];

  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function log(t, d) { if (api && api.log) api.log(t, d); }
  function fmtDate(iso) { try { return new Date(iso).toLocaleString(undefined, { dateStyle: "long", timeStyle: "short" }); } catch (e) { return iso; } }

  /* ---------- persistent bits ---------- */
  function getSub() { return Store.get("meta", "submission").catch(function () { return null; }); }
  function getToken() {
    return Store.get("meta", "submit-token").then(function (t) {
      if (t) return t;
      var n = (window.crypto && crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(16).slice(2)).replace(/-/g, "");
      return Store.put("meta", "submit-token", n).then(function () { return n; });
    });
  }
  function isLocked() { return !!(sub && sub.status === "final"); }

  function fmtSize(n) { return U.formatBytes(n); }

  function updateSend() { $("#rv-send").disabled = busy || isLocked(); }
  function showError(msg) { var e = $("#rv-error"); e.textContent = msg || ""; e.hidden = !msg; }

  function explain(e) {
    var c = e && e.code;
    if (c === "not_configured") return "Sending isn't set up on this copy of the page.";
    if (c === "already_submitted" || c === "locked") return "A capsule has already been sealed here, so this one can't be sent. Nothing was changed.";
    if (c === "network" || c === "cancelled") return "I couldn't reach the server. Everything is safe on this device. Check your connection and press the button again; it will pick up where it stopped.";
    if (c === "verify_failed") return "A file kept arriving damaged, so I stopped before sealing. Everything is safe on this device. Please try again.";
    if (c === "too_large") return "The capsule is too large to send. You can download a backup instead.";
    if (c === "incomplete" || c === "name_conflict") return "The server didn't accept the files as complete, so nothing was sealed. Please try again; if it keeps happening, download a backup.";
    return "Something went wrong" + (e && e.message ? " (" + e.message + ")" : "") + ". Nothing was sealed and everything is safe on this device. Please try again.";
  }

  /* ---------- progress ---------- */
  function paint(p) {
    var pct = Math.round((p.fraction || 0) * 100), bar = $("#rv-bar");
    bar.style.width = pct + "%"; $("#rv-barwrap").setAttribute("aria-valuenow", String(pct));
    var t = { begin: "Opening your capsule…", uploading: "Sending file " + Math.min(p.filesDone + 1, p.filesTotal) + " of " + p.filesTotal + " · " + pct + "%", finalizing: "Checking that everything arrived safely…", done: "Sealed." }[p.phase] || "";
    $("#rv-phase").textContent = t;
  }
  function onRetry(r) { $("#rv-phase").textContent = "Connection hiccup. Trying again in " + Math.round(r.inMs / 1000) + "s (attempt " + r.attempt + " of " + r.of + ")…"; log("upload_retry", { attempt: r.attempt, reason: r.reason }); }

  function ctx() { return { cfg: cfg, answers: api.getAnswers(), getVoice: api.getVoice }; }

  // answers.json / events.json / love-letter.txt are snapshotted at the moment of sealing and re-used on every retry or resume,
  // so a resumed upload always carries byte-identical files (the server refuses a different file under the same name).
  function freeze(c) {
    return Store.get("meta", "snapshot:" + token).then(function (snap) {
      var names = ["answers.json", "events.json", "love-letter.txt"];
      if (snap && snap.files) {
        c.files.forEach(function (f) { if (snap.files[f.name]) { f.blob = new Blob([snap.files[f.name]], { type: f.mime }); } });
      } else {
        snap = { files: {} };
        return Promise.all(c.files.filter(function (f) { return names.indexOf(f.name) >= 0; }).map(function (f) { return f.blob.text().then(function (t) { snap.files[f.name] = t; }); }))
          .then(function () { return Store.put("meta", "snapshot:" + token, snap); }).then(function () { return c; });
      }
    }).then(function () {
      return c.files.reduce(function (p, f) { return p.then(function () { return A.sha256(f.blob).then(function (h) { f.sha256 = h; f.size = f.blob.size; }); }); }, Promise.resolve()).then(function () { return c; });
    });
  }

  /* ---------- seal ---------- */
  function seal() {
    if (busy || isLocked()) return;
    busy = true; showError(""); updateSend();
    $("#rv-progress").hidden = false; paint({ phase: "begin", fraction: 0, filesDone: 0, filesTotal: 1 });
    log("seal_pressed");
    var c;
    getToken().then(function (t) { token = t; return A.collect(ctx()); }).then(function (col) { c = col; return freeze(col); }).then(function () {
      frozen = c;
      if (!B.url) return { local: true };
      uploader = uploader || window.CapsuleUploader.create(cfg);
      return uploader.send(c.files, { token: token, meta: { recipient: cfg.recipientName || "", ua: navigator.userAgent, lang: navigator.language, tz: Intl.DateTimeFormat().resolvedOptions().timeZone }, clientMeta: { totalBytes: c.totalBytes, fileCount: c.files.length, skipped: c.notes.skipped }, onProgress: paint, onRetry: onRetry })
        .catch(function (e) {
          // the server may already have sealed this very submission (its answer got lost): ask again instead of failing
          if (e && e.code === "locked" && e.response && e.response.archiveId) return uploader.finalizeOnly(e.response.archiveId, token, c.files.map(function (f) { return f.name; }), {}, onRetry);
          throw e;
        });
    }).then(function (res) {
      var now = new Date().toISOString();
      var rec = res.local
        ? { status: "final", mode: "local", archiveId: null, finalizedAt: now, fileCount: c.files.length, verified: false }
        : { status: "final", mode: "drive", archiveId: res.archiveId, createdAt: res.createdAt, finalizedAt: res.finalizedAt, fileCount: res.fileCount, verified: true };
      return Store.put("meta", "submission", rec).then(function () { sub = rec; });
    }).then(function () {
      log("sealed", { archiveId: sub.archiveId, mode: sub.mode }); busy = false; paint({ phase: "done", fraction: 1, filesDone: 1, filesTotal: 1 });
      if (api.vibrate) api.vibrate([30, 40, 60]);
      setTimeout(function () { api.next(); }, 700);
    }).catch(function (e) {
      busy = false; log("seal_failed", { code: e && e.code });
      showError(explain(e)); $("#rv-progress").hidden = true; // answers stay frozen once sealing started
      $("#rv-send").textContent = "Try again"; updateSend();
    });
  }

  /* ---------- backup ---------- */
  function download(blob, name) {
    var url = URL.createObjectURL(blob); urls.push(url);
    var a = document.createElement("a"); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
  }
  function backup(btn) {
    var orig = btn.textContent; btn.disabled = true; btn.textContent = "Preparing…";
    var job = frozen ? Promise.resolve(frozen) : A.collect(ctx());
    return job.then(function (c) { return A.backupZip(c, sub); }).then(function (zip) {
      var id = sub && sub.archiveId ? sub.archiveId : "time-capsule-" + new Date().toISOString().slice(0, 10);
      download(zip, id + "-backup.zip"); log("backup_downloaded", { bytes: zip.size });
    }).catch(function (e) { showError("Couldn't create the backup: " + (e && e.message || "unknown error")); })
      .then(function () { btn.disabled = false; btn.textContent = orig; });
  }

  /* ---------- sealed state on the ending screen ---------- */
  function paintEnding() {
    var box = $("#end-sealed"); if (!box) return;
    if (!isLocked()) { box.hidden = true; $("#restart").hidden = false; return; }
    box.hidden = false; $("#restart").hidden = true;
    $("#end-archive").textContent = sub.mode === "drive"
      ? "Sealed " + fmtDate(sub.finalizedAt) + " · Archive " + sub.archiveId + " · " + sub.fileCount + " files verified"
      : "Sealed " + fmtDate(sub.finalizedAt) + " · kept on this device (not sent anywhere)";
  }

  /* ---------- screen ---------- */
  screens.review = {
    init: function (a) {
      api = a; cfg = a.cfg; RV = cfg.review || {}; B = cfg.backend || {};
      $("#rv-eyebrow").textContent = RV.eyebrow || ""; $("#rv-eyebrow").hidden = !RV.eyebrow;
      $("#rv-title").textContent = RV.title || ""; $("#rv-lede").textContent = RV.lede || ""; $("#rv-fine").textContent = RV.fine || "";
      $("#rv-send").addEventListener("click", seal);
      $("#end-backup").addEventListener("click", function () { backup($("#end-backup")); });
      var oldEnter = screens.ending && screens.ending.enter;
      if (screens.ending) screens.ending.enter = function () { paintEnding(); if (oldEnter) oldEnter.apply(this, arguments); };
      getSub().then(function (s) {
        sub = s; paintEnding();
        var preview = new URLSearchParams(location.search).get("preview");
        if (isLocked() && !preview) api.goTo("ending");   // already sealed on this device: nothing to do but show the ending
      });
    },
    enter: function () {
      // recording ends here, so the file that gets sent is the finished one
      if (R.state() === "recording" || R.state() === "paused" || R.state() === "starting") R.stop();
      showError(""); $("#rv-progress").hidden = true;
      $("#rv-send").textContent = (B.url ? RV.sendLabel : RV.localLabel) || "Done"; updateSend();
      log("final_page_shown");
    },
    leave: function () {},
    reset: function () { frozen = null; busy = false; showError(""); }
  };

  window.CapsuleReview = { isLocked: isLocked, submission: function () { return sub; } };
})();
