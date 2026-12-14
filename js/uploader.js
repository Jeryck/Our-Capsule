/* uploader.js — sends the archive to the Apps Script backend in chunks, with progress, retry, resume and verification.
   Protocol: text/plain JSON POSTs (avoids CORS preflight on Apps Script). Nothing secret is in this file: the backend
   talks to Google Drive with its own identity. The server verifies every file (size + SHA-256) before it says "done",
   and `finalize` only succeeds when every listed file is fully uploaded and verified. */
(function () {
  "use strict";
  var Store = window.CapsuleStore;

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function b64(u8) { var s = "", step = 0x8000; for (var i = 0; i < u8.length; i += step) s += String.fromCharCode.apply(null, u8.subarray(i, i + step)); return btoa(s); }
  function mkErr(code, message, extra) { var e = new Error(message || code); e.code = code; if (extra) for (var k in extra) e[k] = extra[k]; return e; }

  var FATAL = { locked: 1, already_submitted: 1, bad_token: 1, too_large: 1, too_many_files: 1, name_conflict: 1, bad_size: 1, bad_hash: 1, unknown_archive: 1, incomplete: 1 };

  function create(cfg) {
    var B = cfg.backend || {}, url = B.url, delays = B.retryDelaysMs || [1500, 4000, 10000, 20000], aborted = false, ctl = null;

    function post(body) {
      // one HTTP attempt; resolves with parsed JSON or rejects with a retryable "network" error
      ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
      var timer = setTimeout(function () { if (ctl) ctl.abort(); }, B.requestTimeoutMs || 90000);
      return fetch(url, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(body), redirect: "follow", signal: ctl ? ctl.signal : undefined })
        .then(function (r) { clearTimeout(timer); return r.text(); })
        .then(function (t) { try { return JSON.parse(t); } catch (e) { throw mkErr("network", "The server's answer wasn't understood."); } })
        .catch(function (e) { clearTimeout(timer); if (e && e.code) throw e; throw mkErr("network", aborted ? "Cancelled." : "Couldn't reach the server."); });
    }
    // retries network trouble and transient Drive errors with back-off; returns the final JSON (ok or a definite refusal)
    function call(body, onRetry) {
      var attempt = 0;
      function go() {
        if (aborted) return Promise.reject(mkErr("cancelled", "Cancelled."));
        return post(body).then(function (res) {
          if (res && res.ok === false && !FATAL[res.error] && res.error !== "offset_mismatch" && res.error !== "verify_failed" && attempt < delays.length) return retry(res);
          return res;
        }, function (e) { if (attempt < delays.length && !aborted) return retry(e); throw e; });
      }
      function retry(why) {
        var d = delays[attempt++]; if (onRetry) onRetry({ attempt: attempt, of: delays.length, inMs: d, reason: why && (why.error || why.code) });
        return sleep(d).then(go);
      }
      return go();
    }

    function saveProgress(token, data) { return Store.put("meta", "upload:" + token, data).catch(function () {}); }
    function loadProgress(token) { return Store.get("meta", "upload:" + token).catch(function () { return null; }); }

    /* files: [{name, kind, blob, mime, size, sha256}]; opts: { token, meta, onProgress(p), onRetry(r) } */
    function send(files, opts) {
      opts = opts || {};
      var token = opts.token, total = files.reduce(function (a, f) { return a + f.size; }, 0), sent = 0, base = 0, cur = 0, state = { archiveId: null };
      aborted = false;
      function progress(extra) {
        var p = { sentBytes: Math.min(sent, total), totalBytes: total, fraction: total ? Math.min(1, sent / total) : 1, filesDone: 0, filesTotal: files.length, current: null };
        if (extra) for (var k in extra) p[k] = extra[k];
        if (opts.onProgress) opts.onProgress(p);
      }
      if (!url) return Promise.reject(mkErr("not_configured", "No backend address is set."));
      var multiple = 262144, chunkBytes = Math.max(multiple, Math.floor((B.chunkBytes || 1310720) / multiple) * multiple);

      progress({ phase: "begin" });
      return call({ action: "begin", token: token, meta: opts.meta || {} }, opts.onRetry).then(function (b) {
        if (!b || !b.ok) throw mkErr(b && b.error || "network", b && b.message || "The server refused to start.", { response: b });
        state.archiveId = b.archiveId; state.createdAt = b.createdAt; state.resumed = !!b.resumed;
        if (b.chunkMultiple) { multiple = b.chunkMultiple; chunkBytes = Math.max(multiple, Math.floor(chunkBytes / multiple) * multiple); }
        saveProgress(token, { archiveId: b.archiveId, createdAt: b.createdAt, at: Date.now() });
        var filesDone = 0;
        return files.reduce(function (p, f) {
          return p.then(function () {
            return uploadOne(f).then(function () { filesDone++; progress({ phase: "uploading", filesDone: filesDone, current: f.name }); });
          });
        }, Promise.resolve()).then(function () { return filesDone; });
      }).then(function () {
        progress({ phase: "finalizing", filesDone: files.length });
        return call({ action: "finalize", archiveId: state.archiveId, token: token, files: files.map(function (f) { return f.name; }), meta: opts.clientMeta || {} }, opts.onRetry);
      }).then(function (fin) {
        if (!fin || !fin.ok) throw mkErr(fin && fin.error || "network", fin && fin.message || "The server could not finalize.", { response: fin });
        if (!fin.verified || fin.fileCount !== files.length) throw mkErr("verify_failed", "The server's check of the upload didn't match.", { response: fin });
        progress({ phase: "done", filesDone: files.length, fraction: 1 });
        return fin;
      });

      function uploadOne(f) {
        var restarts = 0;
        function setCounted(n) { cur = n; sent = base + n; progress({ phase: "uploading", current: f.name }); }
        function start() {
          return call({ action: "start", archiveId: state.archiveId, name: f.name, kind: f.kind, size: f.size, sha256: f.sha256, mime: f.mime }, opts.onRetry).then(function (s) {
            if (!s || !s.ok) throw mkErr(s && s.error || "network", s && s.message || "Couldn't start uploading " + f.name, { response: s });
            setCounted(s.done ? f.size : (s.offset || 0));   // bytes the server already holds (resume)
            return s;
          });
        }
        function resync(off) { setCounted(off); return loop(off); }
        function loop(offset) {
          if (offset >= f.size) return Promise.resolve();
          var end = Math.min(f.size, offset + chunkBytes);
          return f.blob.slice(offset, end).arrayBuffer().then(function (ab) {
            return call({ action: "chunk", archiveId: state.archiveId, name: f.name, offset: offset, data: b64(new Uint8Array(ab)) }, opts.onRetry);
          }).then(function (r) {
            if (r && r.ok) { var n = r.done ? f.size : r.offset; setCounted(n); return r.done ? null : loop(n); }
            if (r && r.error === "offset_mismatch") return resync(r.offset);
            if (r && r.error === "drive_error" && typeof r.offset === "number") return resync(r.offset);
            if (r && r.error === "verify_failed") {       // the server discarded that copy: start this one file over
              if (++restarts > 2) throw mkErr("verify_failed", f.name + " kept arriving damaged.", { response: r });
              setCounted(0); return start().then(function (s) { return s.done ? null : loop(s.offset || 0); });
            }
            throw mkErr(r && r.error || "network", r && r.message || "Upload of " + f.name + " failed.", { response: r });
          });
        }
        return start().then(function (s) { if (s.done) return; return loop(s.offset || 0); }).then(function () { base += f.size; cur = 0; sent = base; });
      }
    }
    // asks the server to finalize again (used when a finalize succeeded but its answer never arrived)
    function finalizeOnly(archiveId, token, names, meta, onRetry) {
      return call({ action: "finalize", archiveId: archiveId, token: token, files: names, meta: meta || {} }, onRetry).then(function (fin) {
        if (!fin || !fin.ok) throw mkErr(fin && fin.error || "network", fin && fin.message || "The server could not finalize.", { response: fin });
        return fin;
      });
    }
    return { finalizeOnly: finalizeOnly, send: send, abort: function () { aborted = true; if (ctl) try { ctl.abort(); } catch (e) {} }, ping: function () { return post({ action: "ping" }); } };
  }

  window.CapsuleUploader = { create: create };
})();
