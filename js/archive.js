/* archive.js — gathers everything that belongs to the time capsule into a flat list of files, hashes them,
   and can also pack them into a plain .zip for a local backup (no libraries; "stored", i.e. uncompressed). */
(function () {
  "use strict";
  var U = window.AudioUtils, R = window.ReactionRecorder;

  /* ---------- hashing ---------- */
  function sha256(blob) {
    if (!(window.crypto && crypto.subtle)) return Promise.reject(new Error("This browser can't verify files (needs a secure https page)."));
    return blob.arrayBuffer().then(function (ab) { return crypto.subtle.digest("SHA-256", ab); }).then(function (d) {
      var b = new Uint8Array(d), s = ""; for (var i = 0; i < b.length; i++) s += (b[i] < 16 ? "0" : "") + b[i].toString(16); return s;
    });
  }

  /* ---------- helpers ---------- */
  function jsonBlob(o) { return new Blob([JSON.stringify(o, null, 2)], { type: "application/json" }); }
  function extFor(type, fallback) {
    var t = (type || "").toLowerCase();
    if (t.indexOf("mp4") >= 0) return t.indexOf("video") === 0 ? "mp4" : "m4a";
    if (t.indexOf("webm") >= 0) return "webm";
    if (t.indexOf("ogg") >= 0) return "ogg";
    if (t.indexOf("jpeg") >= 0 || t.indexOf("jpg") >= 0) return "jpg";
    if (t.indexOf("png") >= 0) return "png";
    if (t.indexOf("webp") >= 0) return "webp";
    if (t.indexOf("gif") >= 0) return "gif";
    if (t.indexOf("mpeg") >= 0) return "mp3";
    if (t.indexOf("wav") >= 0) return "wav";
    return fallback || "bin";
  }
  function fetchAsset(url) {
    return fetch(url, { cache: "no-cache" }).then(function (r) {
      if (!r.ok) return null;
      var ct = (r.headers.get("content-type") || "").toLowerCase();
      if (ct.indexOf("text/html") >= 0) return null;
      return r.blob().then(function (b) { return b.size ? b : null; });
    }).catch(function () { return null; });
  }
  function pad(n) { return (n < 10 ? "0" : "") + n; }
  function slug(s) { return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "item"; }

  function letterText(cfg) {
    var L = cfg.letter || {}, out = [];
    if (L.greeting) out.push(L.greeting, "");
    (L.paragraphs || L.body || []).forEach(function (p) { out.push(p, ""); });
    if (L.closing) out.push(L.closing);
    if (L.signature) out.push(L.signature);
    return out.join("\n");
  }

  /* ---------- build the list ---------- */
  // ctx: { cfg, answers, getVoice() -> Promise<{blob, origin}|null> }
  function collect(ctx) {
    var cfg = ctx.cfg, files = [], notes = { skipped: [] }, now = new Date();

    var answers = {
      archiveFormat: 1, sessionId: window.Capsule && Capsule.sessionId, recordedAt: now.toISOString(),
      recipient: cfg.recipientName || "", from: cfg.fromName || "",
      answers: (cfg.questions || []).map(function (q) { return { id: q.id, question: q.prompt, answer: (ctx.answers && ctx.answers[q.id]) || "" }; })
    };
    files.push({ name: "answers.json", kind: "answers", blob: jsonBlob(answers), mime: "application/json" });
    files.push({ name: "events.json", kind: "answers", blob: jsonBlob({ sessionId: Capsule.sessionId, events: Capsule.events() }), mime: "application/json" });
    files.push({ name: "love-letter.txt", kind: "letter", blob: new Blob([letterText(cfg)], { type: "text/plain" }), mime: "text/plain" });

    var photos = (cfg.gallery && cfg.gallery.photos) || [];
    var jobs = [];

    jobs.push(Promise.resolve(ctx.getVoice ? ctx.getVoice() : null).then(function (v) {
      if (v && v.blob) files.push({ name: "voice-message." + extFor(v.blob.type, "audio"), kind: "audio", blob: v.blob, mime: v.blob.type || "audio/mpeg" });
      else notes.skipped.push("voice message (not found)");
    }).catch(function () { notes.skipped.push("voice message (error)"); }));

    var photoRes = new Array(photos.length);
    photos.forEach(function (p, i) {
      jobs.push(fetchAsset(p.src).then(function (b) {
        if (b) photoRes[i] = { name: "photo-" + pad(i + 1) + "-" + slug((p.src || "").split("/").pop().replace(/\.[a-z0-9]+$/i, "")) + "." + extFor(b.type, (p.src.match(/\.([a-z0-9]+)$/i) || [])[1]), kind: "photos", blob: b, mime: b.type || "image/jpeg" };
        else notes.skipped.push(p.src + " (not found)");
      }));
    });

    var recRes = [];
    jobs.push(R.listSessions().then(function (sessions) {
      sessions.sort(function (a, b) { return (a.startedAt || 0) - (b.startedAt || 0); });
      var cur = R.session(), list = sessions.slice();
      if (cur && cur.sid && !list.some(function (s) { return s.sid === cur.sid; })) list.push({ sid: cur.sid, segments: cur.segments });
      return list.reduce(function (p, s, si) {
        return p.then(function () {
          return (s.segments || []).reduce(function (q, seg) {
            return q.then(function () {
              if (!seg.complete || !seg.size) return;
              return R.loadBlob(s.sid, seg.n).then(function (b) {
                if (!b || !b.size) { notes.skipped.push("reaction " + s.sid + " part " + (seg.n + 1) + " (missing)"); return; }
                var audioOnly = seg.kind === "audio";
                recRes.push({ name: "reaction-" + pad(si + 1) + "-part" + pad(seg.n + 1) + "-" + seg.mode + "." + extFor(b.type, audioOnly ? "m4a" : "webm"), kind: "reactions", blob: b, mime: b.type || "video/webm" });
              });
            });
          }, Promise.resolve());
        });
      }, Promise.resolve());
    }).catch(function () { notes.skipped.push("reaction recordings (could not be read)"); }));

    return Promise.all(jobs).then(function () {
      photoRes.forEach(function (f) { if (f) files.push(f); });
      recRes.forEach(function (f) { files.push(f); });
      // hash everything
      return files.reduce(function (p, f) { return p.then(function () { return sha256(f.blob).then(function (h) { f.sha256 = h; f.size = f.blob.size; }); }); }, Promise.resolve());
    }).then(function () {
      var seen = {}; files.forEach(function (f) { var n = f.name, k = 1; while (seen[n]) { n = f.name.replace(/(\.[^.]+)?$/, "-" + (++k) + "$1"); } f.name = n; seen[n] = 1; });
      return { files: files, notes: notes, totalBytes: files.reduce(function (a, f) { return a + f.size; }, 0) };
    });
  }

  /* ---------- zip (store only) ---------- */
  var CRC_T = (function () { var t = new Uint32Array(256), c, n, k; for (n = 0; n < 256; n++) { c = n; for (k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function crc32(u8) { var c = 0xffffffff; for (var i = 0; i < u8.length; i++) c = CRC_T[(c ^ u8[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
  function dosTime(d) { return { time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() }; }
  function u16(v) { return [v & 255, (v >>> 8) & 255]; }
  function u32(v) { return [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255]; }

  // entries: [{ name, blob, folder? }]  ->  Promise<Blob(application/zip)>   (files under 4 GB each, fine here)
  function zip(entries, when) {
    var parts = [], central = [], offset = 0, dt = dosTime(when || new Date()), enc = new TextEncoder();
    return entries.reduce(function (p, e) {
      return p.then(function () {
        return e.blob.arrayBuffer().then(function (ab) {
          var data = new Uint8Array(ab), name = enc.encode((e.folder ? e.folder + "/" : "") + e.name), crc = crc32(data);
          var head = new Uint8Array([].concat([0x50, 0x4b, 3, 4], u16(20), u16(0x0800), u16(0), u16(dt.time), u16(dt.date), u32(crc), u32(data.length), u32(data.length), u16(name.length), u16(0)));
          parts.push(head, name, data);
          central.push({ name: name, crc: crc, size: data.length, offset: offset });
          offset += head.length + name.length + data.length;
        });
      });
    }, Promise.resolve()).then(function () {
      var cdStart = offset, cdSize = 0;
      central.forEach(function (c) {
        var h = new Uint8Array([].concat([0x50, 0x4b, 1, 2], u16(20), u16(20), u16(0x0800), u16(0), u16(dt.time), u16(dt.date), u32(c.crc), u32(c.size), u32(c.size), u16(c.name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(c.offset)));
        parts.push(h, c.name); cdSize += h.length + c.name.length;
      });
      parts.push(new Uint8Array([].concat([0x50, 0x4b, 5, 6], u16(0), u16(0), u16(central.length), u16(central.length), u32(cdSize), u32(cdStart), u16(0))));
      return new Blob(parts, { type: "application/zip" });
    });
  }

  var FOLDER = { answers: "1 Answers", letter: "2 Love letter", audio: "3 Voice message", reactions: "4 Reactions", photos: "5 Photos", meta: "0 Archive info" };
  // a backup zip laid out like the Drive archive, plus the manifest of what's in it
  function backupZip(collected, info) {
    var manifest = { archiveId: info && info.archiveId || null, createdAt: new Date().toISOString(), note: "Local backup of the time capsule. Hashes are SHA-256.",
      files: collected.files.map(function (f) { return { name: f.name, kind: f.kind, size: f.size, sha256: f.sha256 }; }), notIncluded: collected.notes.skipped, submission: info || null };
    var entries = collected.files.map(function (f) { return { name: f.name, blob: f.blob, folder: FOLDER[f.kind] }; });
    entries.push({ name: "manifest.json", blob: jsonBlob(manifest), folder: FOLDER.meta });
    return zip(entries);
  }

  window.CapsuleArchive = { collect: collect, sha256: sha256, zip: zip, backupZip: backupZip, crc32: crc32, extFor: extFor };
})();
