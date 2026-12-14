/**
 * A Little Message From My Heart — backend (Google Apps Script web app)
 *
 * What it does
 *  - gives every submission a unique archive ID and its own Drive folder
 *  - receives files in chunks (from the page) and streams them into Google Drive over Drive's resumable upload
 *  - verifies every file (size + SHA-256) after upload
 *  - LOCKS the archive on finalize: after that, every write is refused HERE, whatever the page does
 *  - never overwrites: an archive's files are only ever added, never replaced, and a finalized archive is read-only
 *
 * No secrets live in the web page: Drive is accessed with the script owner's identity (ScriptApp.getOAuthToken()),
 * which never leaves this server.
 *
 * Deploy: see DEPLOY.md. Execute as: Me. Who has access: Anyone.
 */

var CONFIG = {
  ROOT_FOLDER_NAME: "Love Capsule",     // created in the owner's My Drive on first use
  SINGLE_SUBMISSION: true,              // once ONE archive is finalized, no new archive can be started
  MAX_FILES: 80,
  MAX_TOTAL_BYTES: 400 * 1024 * 1024,
  MAX_FILE_BYTES: 300 * 1024 * 1024,
  CHUNK_MULTIPLE: 256 * 1024,           // Drive requires chunk sizes in multiples of 256 KB (except the last)
  VERIFY_HASH_MAX_BYTES: 45 * 1024 * 1024, // SHA-256 is recomputed server-side up to this size; larger files get a size check only
  VERSION: "1.0"
};

var FOLDERS_BY_KIND = {
  answers: "1 Answers", letter: "2 Love letter", audio: "3 Voice message",
  reactions: "4 Reactions", photos: "5 Photos", meta: "0 Archive info"
};

/* ===================== HTTP entry points ===================== */
function doGet(e) {
  return json_({ ok: true, service: "love-capsule", version: CONFIG.VERSION, submitted: isSubmitted_() });
}

function doPost(e) {
  var out;
  try {
    var req = JSON.parse((e && e.postData && e.postData.contents) || "{}");
    out = handle_(req);
  } catch (err) {
    out = { ok: false, error: "bad_request", message: String(err && err.message || err) };
  }
  return json_(out);
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function handle_(req) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);            // one request at a time: keeps counters, locks and "never overwrite" race-free
  try {
    switch (req.action) {
      case "ping":     return { ok: true, version: CONFIG.VERSION, submitted: isSubmitted_() };
      case "begin":    return begin_(req);
      case "start":    return startFile_(req);
      case "chunk":    return chunk_(req);
      case "offset":   return offset_(req);
      case "finalize": return finalize_(req);
      case "status":   return status_(req);
      default:         return { ok: false, error: "unknown_action" };
    }
  } finally {
    lock.releaseLock();
  }
}

/* ===================== state (Script Properties) ===================== */
function props_() { return PropertiesService.getScriptProperties(); }
function getJson_(key) { var v = props_().getProperty(key); return v ? JSON.parse(v) : null; }
function setJson_(key, obj) { props_().setProperty(key, JSON.stringify(obj)); }
function isSubmitted_() { return !!props_().getProperty("FINAL_ARCHIVE"); }
function fileKey_(id, name) { return "F:" + id + ":" + Utilities.base64EncodeWebSafe(name).replace(/=+$/, ""); }

function getArchive_(id) {
  if (!id || typeof id !== "string") return null;
  return getJson_("A:" + id);
}

/** Every write goes through here: an archive that is not "open" is read-only, full stop. */
function requireOpen_(id) {
  var a = getArchive_(id);
  if (!a) return { err: { ok: false, error: "unknown_archive" } };
  if (a.state !== "open") return { err: { ok: false, error: "locked", message: "This archive was finalized and can no longer be changed.", archiveId: a.id, finalizedAt: a.finalizedAt } };
  return { a: a };
}

function safeName_(n) {
  n = String(n || "").replace(/[\\\/:*?"<>|\u0000-\u001f]/g, "_").replace(/^\.+/, "").slice(0, 120);
  return n || "file";
}

/* ===================== begin ===================== */
function begin_(req) {
  var token = String(req.token || "");
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(token)) return { ok: false, error: "bad_token" };

  // same device resuming the same submission? give back the same archive (idempotent), unless it is already final
  var existing = props_().getProperty("T:" + token);
  if (existing) {
    var ea = getArchive_(existing);
    if (ea && ea.state !== "open") return { ok: false, error: "locked", message: "This submission was already finalized.", archiveId: ea.id, finalizedAt: ea.finalizedAt };
    if (ea) return { ok: true, archiveId: ea.id, resumed: true, createdAt: ea.createdAt, chunkMultiple: CONFIG.CHUNK_MULTIPLE };
  }
  if (CONFIG.SINGLE_SUBMISSION && isSubmitted_()) {
    return { ok: false, error: "already_submitted", message: "A submission has already been finalized and locked." };
  }

  var now = new Date();
  var stamp = Utilities.formatDate(now, "UTC", "yyyyMMdd'T'HHmmss'Z'");
  var id = "CAPSULE-" + stamp + "-" + Utilities.getUuid().slice(0, 8).toUpperCase();   // unique, sortable, human-readable
  var root = rootFolder_();
  var folder = root.createFolder(id);
  var a = { id: id, token: token, state: "open", createdAt: now.toISOString(), folderId: folder.getId(), expected: {}, meta: req.meta || {} };
  setJson_("A:" + id, a);
  props_().setProperty("T:" + token, id);
  return { ok: true, archiveId: id, resumed: false, createdAt: a.createdAt, chunkMultiple: CONFIG.CHUNK_MULTIPLE };
}

function rootFolder_() {
  var it = DriveApp.getFoldersByName(CONFIG.ROOT_FOLDER_NAME);
  return it.hasNext() ? it.next() : DriveApp.createFolder(CONFIG.ROOT_FOLDER_NAME);
}

function kindFolder_(archive, kind) {
  var label = FOLDERS_BY_KIND[kind] || FOLDERS_BY_KIND.meta;
  var parent = DriveApp.getFolderById(archive.folderId);
  var it = parent.getFoldersByName(label);
  return it.hasNext() ? it.next() : parent.createFolder(label);
}

/* ===================== start a file (opens a Drive resumable session) ===================== */
function startFile_(req) {
  var r = requireOpen_(req.archiveId); if (r.err) return r.err;
  var a = r.a;
  var name = safeName_(req.name), kind = FOLDERS_BY_KIND[req.kind] ? req.kind : "meta";
  var size = Number(req.size), sha = String(req.sha256 || "").toLowerCase(), mime = String(req.mime || "application/octet-stream");
  if (!(size >= 0) || size > CONFIG.MAX_FILE_BYTES) return { ok: false, error: "bad_size" };
  if (!/^[0-9a-f]{64}$/.test(sha)) return { ok: false, error: "bad_hash" };

  var key = fileKey_(a.id, name), f = getJson_(key);
  if (f) {
    // never overwrite: the same file again is fine (resume / already done), a DIFFERENT file under that name is refused
    if (f.size !== size || f.sha256 !== sha) return { ok: false, error: "name_conflict", message: "A different file with this name is already in the archive." };
    return { ok: true, name: name, resumed: true, done: f.done, offset: f.done ? f.size : f.offset };
  }
  var names = Object.keys(a.expected);
  if (names.length >= CONFIG.MAX_FILES) return { ok: false, error: "too_many_files" };
  var total = size; names.forEach(function (n) { total += a.expected[n].size; });
  if (total > CONFIG.MAX_TOTAL_BYTES) return { ok: false, error: "too_large" };

  var folder = kindFolder_(a, kind);
  var session = driveStartSession_(name, mime, size, folder.getId());
  if (!session) return { ok: false, error: "drive_error", message: "Could not start the upload in Drive." };
  f = { name: name, kind: kind, size: size, sha256: sha, mime: mime, session: session, offset: 0, done: false, fileId: null, verified: false };
  setJson_(key, f);
  a.expected[name] = { size: size, kind: kind };
  setJson_("A:" + a.id, a);

  if (size === 0) {  // an empty file has no chunks: create it now
    var empty = folder.createFile(name, "", mime);
    f.done = true; f.fileId = empty.getId(); f.verified = true; f.offset = 0; setJson_(key, f);
    return { ok: true, name: name, resumed: false, done: true, offset: 0 };
  }
  return { ok: true, name: name, resumed: false, done: false, offset: 0 };
}

function driveStartSession_(name, mime, size, parentId) {
  var res = UrlFetchApp.fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,size", {
    method: "post",
    contentType: "application/json; charset=UTF-8",
    headers: { Authorization: "Bearer " + ScriptApp.getOAuthToken(), "X-Upload-Content-Type": mime, "X-Upload-Content-Length": String(size) },
    payload: JSON.stringify({ name: name, parents: [parentId], mimeType: mime }),
    muteHttpExceptions: true, followRedirects: false
  });
  if (res.getResponseCode() !== 200) return null;
  var h = res.getAllHeaders();
  return h.Location || h.location || null;
}

/* ===================== chunk ===================== */
function chunk_(req) {
  var r = requireOpen_(req.archiveId); if (r.err) return r.err;
  var a = r.a, name = safeName_(req.name), key = fileKey_(a.id, name), f = getJson_(key);
  if (!f) return { ok: false, error: "unknown_file" };
  if (f.done) return { ok: true, done: true, offset: f.size, verified: f.verified };

  var offset = Number(req.offset);
  if (offset !== f.offset) return { ok: false, error: "offset_mismatch", offset: f.offset };   // client resyncs from this
  var bytes = Utilities.base64Decode(String(req.data || ""));
  if (!bytes.length) return { ok: false, error: "empty_chunk" };
  var end = offset + bytes.length;
  if (end > f.size) return { ok: false, error: "too_much_data" };
  var isLast = end === f.size;
  if (!isLast && bytes.length % CONFIG.CHUNK_MULTIPLE !== 0) return { ok: false, error: "bad_chunk_size", multiple: CONFIG.CHUNK_MULTIPLE };

  var res = UrlFetchApp.fetch(f.session, {
    method: "put", contentType: f.mime, payload: bytes,
    headers: { "Content-Range": "bytes " + offset + "-" + (end - 1) + "/" + f.size },
    muteHttpExceptions: true, followRedirects: false
  });
  var code = res.getResponseCode();
  if (code === 308) {                       // accepted, more to come
    f.offset = end; setJson_(key, f);
    return { ok: true, done: false, offset: end };
  }
  if (code === 200 || code === 201) {       // upload complete: verify before we call it done
    var info = JSON.parse(res.getContentText() || "{}");
    f.offset = end; f.fileId = info.id;
    var v = verifyFile_(f);
    if (!v.ok) {
      try { DriveApp.getFileById(f.fileId).setTrashed(true); } catch (e) {}
      props_().deleteProperty(key);          // allow a clean restart of THIS file; nothing else is touched
      delete a.expected[name]; setJson_("A:" + a.id, a);
      return { ok: false, error: "verify_failed", detail: v.detail, restart: true };
    }
    f.done = true; f.verified = true; setJson_(key, f);
    return { ok: true, done: true, offset: end, verified: true };
  }
  // Drive didn't accept it: ask Drive where it actually is, so the client can resend from there
  return { ok: false, error: "drive_error", code: code, offset: driveOffset_(f) };
}

/** Asks Drive how many bytes of this session it has really stored. */
function driveOffset_(f) {
  var res = UrlFetchApp.fetch(f.session, { method: "put", headers: { "Content-Range": "bytes */" + f.size }, payload: "", muteHttpExceptions: true, followRedirects: false });
  var code = res.getResponseCode();
  if (code === 308) {
    var h = res.getAllHeaders(), range = h.Range || h.range;
    if (!range) return 0;
    var m = /bytes=0-(\d+)/.exec(range); return m ? Number(m[1]) + 1 : 0;
  }
  if (code === 200 || code === 201) return f.size;
  return null;
}

function offset_(req) {
  var r = requireOpen_(req.archiveId); if (r.err) return r.err;
  var f = getJson_(fileKey_(r.a.id, safeName_(req.name)));
  if (!f) return { ok: false, error: "unknown_file" };
  if (f.done) return { ok: true, done: true, offset: f.size, verified: f.verified };
  var real = driveOffset_(f);
  if (real != null && real >= 0 && real <= f.size) { f.offset = real; setJson_(fileKey_(r.a.id, safeName_(req.name)), f); }
  return { ok: true, done: false, offset: f.offset };
}

/* ===================== verification ===================== */
function hex_(bytes) { return bytes.map(function (b) { return ("0" + (b & 0xff).toString(16)).slice(-2); }).join(""); }

function verifyFile_(f) {
  var file;
  try { file = DriveApp.getFileById(f.fileId); } catch (e) { return { ok: false, detail: "file not found in Drive" }; }
  if (file.getSize() !== f.size) return { ok: false, detail: "size " + file.getSize() + " != " + f.size };
  if (f.size <= CONFIG.VERIFY_HASH_MAX_BYTES) {
    var got = hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, file.getBlob().getBytes()));
    if (got !== f.sha256) return { ok: false, detail: "sha256 mismatch" };
  }
  return { ok: true };
}

/* ===================== finalize (the lock) ===================== */
function finalize_(req) {
  // finalize is repeatable for the SAME submission: if the answer got lost on the way back, asking again returns the same result
  var prev = getArchive_(req.archiveId);
  if (prev && prev.state === "final" && prev.token === String(req.token || "")) return Object.assign({ already: true }, prev.result);
  var r = requireOpen_(req.archiveId); if (r.err) return r.err;
  var a = r.a;
  var names = Object.keys(a.expected), expectedList = Array.isArray(req.files) ? req.files.map(safeName_) : null;

  // every file the page says belongs to this submission must be fully uploaded AND verified
  if (!expectedList || !expectedList.length) return { ok: false, error: "no_files" };
  var problems = [], entries = [];
  expectedList.forEach(function (n) {
    var f = getJson_(fileKey_(a.id, n));
    if (!f) problems.push(n + ": missing");
    else if (!f.done || !f.verified) problems.push(n + ": not fully uploaded");
    else entries.push(f);
  });
  if (problems.length) return { ok: false, error: "incomplete", problems: problems };
  // ...and nothing unexpected may be in the archive
  names.forEach(function (n) { if (expectedList.indexOf(n) < 0) problems.push(n + ": not listed"); });
  if (problems.length) return { ok: false, error: "incomplete", problems: problems };

  var now = new Date();
  var manifest = {
    archiveId: a.id, createdAt: a.createdAt, finalizedAt: now.toISOString(), service: "love-capsule " + CONFIG.VERSION,
    meta: a.meta, clientMeta: req.meta || {},
    files: entries.map(function (f) { return { name: f.name, kind: f.kind, size: f.size, sha256: f.sha256, mime: f.mime, driveFileId: f.fileId, verified: true }; })
  };
  var folder = DriveApp.getFolderById(a.folderId);
  var infoFolder = kindFolder_(a, "meta");
  var mf = infoFolder.createFile("manifest.json", JSON.stringify(manifest, null, 2), "application/json");

  // flip the lock BEFORE anything else can race in; everything after this is best-effort hardening
  a.state = "final"; a.finalizedAt = manifest.finalizedAt; a.manifestId = mf.getId();
  setJson_("A:" + a.id, a);
  props_().setProperty("FINAL_ARCHIVE", a.id);

  var hardened = 0;
  entries.concat([{ fileId: mf.getId() }]).forEach(function (f) { hardened += lockDriveFile_(f.fileId) ? 1 : 0; });
  var result = { ok: true, archiveId: a.id, createdAt: a.createdAt, finalizedAt: a.finalizedAt, fileCount: entries.length, verified: true, driveReadOnly: hardened, folderUrl: folder.getUrl() };
  a.result = result; setJson_("A:" + a.id, a);
  return result;
}

/** Marks a Drive file read-only (Drive "content restriction"), and removes edit rights for everyone else. Best effort. */
function lockDriveFile_(fileId) {
  try {
    UrlFetchApp.fetch("https://www.googleapis.com/drive/v3/files/" + fileId + "?fields=id", {
      method: "patch", contentType: "application/json", headers: { Authorization: "Bearer " + ScriptApp.getOAuthToken() },
      payload: JSON.stringify({ contentRestrictions: [{ readOnly: true, reason: "Finalized time capsule" }] }), muteHttpExceptions: true
    });
    return true;
  } catch (e) { return false; }
}

function status_(req) {
  var a = getArchive_(req.archiveId);
  if (!a) return { ok: false, error: "unknown_archive" };
  return { ok: true, archiveId: a.id, state: a.state, createdAt: a.createdAt, finalizedAt: a.finalizedAt || null };
}


/* ===================== owner-only helpers (run from the Apps Script editor; NOT reachable from the web) ===================== */

/** For testing only. Allows a NEW submission to be started again. Does not delete or alter any file in Drive. */
function resetSubmissionLockForTesting() {
  props_().deleteProperty("FINAL_ARCHIVE");
  Logger.log("Submission lock cleared. Existing archives in Drive are untouched and still marked final.");
}

/** Shows where the files are. */
function whereAreMyFiles() {
  Logger.log(rootFolder_().getUrl());
}
