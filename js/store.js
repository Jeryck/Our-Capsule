/* store.js — one shared IndexedDB for everything kept on this device:
     files  : finished blobs (voice preview, finished reaction recordings)
     chunks : recording pieces written every second while recording (so a crash loses ~1s, not everything)
     meta   : small JSON records (recording sessions, event log)
   Keeps a single cached connection. All methods return promises. */
(function () {
  "use strict";
  var NAME = "love-capsule", VERSION = 2, STORES = ["files", "chunks", "meta"], dbp = null;

  function open() {
    if (dbp) return dbp;
    dbp = new Promise(function (resolve, reject) {
      if (!window.indexedDB) return reject(new Error("IndexedDB unavailable"));
      var req;
      try { req = indexedDB.open(NAME, VERSION); } catch (e) { return reject(e); }
      req.onupgradeneeded = function () {
        var db = req.result;
        STORES.forEach(function (s) { if (!db.objectStoreNames.contains(s)) db.createObjectStore(s); });
      };
      req.onsuccess = function () {
        var db = req.result;
        db.onversionchange = function () { db.close(); dbp = null; };
        db.onclose = function () { dbp = null; };
        resolve(db);
      };
      req.onerror = function () { reject(req.error || new Error("IndexedDB open failed")); };
      req.onblocked = function () { reject(new Error("IndexedDB blocked")); };
    });
    dbp.catch(function () { dbp = null; });
    return dbp;
  }

  function run(store, mode, fn) {
    return open().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx;
        try { tx = db.transaction(store, mode); } catch (e) { dbp = null; return reject(e); }
        var req = fn(tx.objectStore(store));
        tx.oncomplete = function () { resolve(req ? req.result : undefined); };
        tx.onerror = tx.onabort = function () { reject(tx.error || new Error("IndexedDB transaction failed")); };
      });
    });
  }
  function bound(prefix) { return IDBKeyRange.bound(prefix, prefix + "￿"); }

  window.CapsuleStore = {
    put: function (store, key, value) { return run(store, "readwrite", function (s) { return s.put(value, key); }); },
    get: function (store, key) { return run(store, "readonly", function (s) { return s.get(key); }); },
    del: function (store, key) { return run(store, "readwrite", function (s) { return s.delete(key); }); },
    delRange: function (store, prefix) { return run(store, "readwrite", function (s) { return s.delete(bound(prefix)); }); },
    // all records whose key starts with prefix, in key order: [{ key, value }]
    range: function (store, prefix) {
      return open().then(function (db) {
        return new Promise(function (resolve, reject) {
          var tx = db.transaction(store, "readonly"), out = [], req = tx.objectStore(store).openCursor(bound(prefix));
          req.onsuccess = function () { var c = req.result; if (c) { out.push({ key: c.key, value: c.value }); c.continue(); } };
          tx.oncomplete = function () { resolve(out); };
          tx.onerror = tx.onabort = function () { reject(tx.error || new Error("IndexedDB read failed")); };
        });
      });
    }
  };
})();
