/* eventlog.js — a timestamped log of what happens in the experience (screens visited, answers given, voice
   message play/pause, letter and photos opened…). While a reaction recording is running each event also carries
   `rt`: milliseconds on the recording's own timeline (pauses excluded), so it lines up with the video.
   Kept in memory and mirrored to IndexedDB; Phase 5 will submit it with the answers. */
(function () {
  "use strict";
  var C = window.Capsule = window.Capsule || {};
  var t0 = performance.now(), events = [], timer = 0;
  C.sessionId = (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : (Date.now().toString(36) + Math.random().toString(16).slice(2));
  C.recClock = null; // set by the recorder: () => ms of recorded video so far, or null when not recording

  function save() {
    timer = 0;
    if (window.CapsuleStore) window.CapsuleStore.put("meta", "events:" + C.sessionId, { sid: C.sessionId, events: events }).catch(function () {});
  }
  C.log = function (type, data) {
    var rt = null;
    try { rt = C.recClock ? C.recClock() : null; } catch (e) {}
    var e = { t: Math.round(performance.now() - t0), rt: rt == null ? null : Math.round(rt), at: new Date().toISOString(), type: type };
    if (data !== undefined) e.data = data;
    events.push(e);
    if (!timer) timer = setTimeout(save, 800);
    return e;
  };
  C.events = function () { return events.slice(); };
  C.flushEvents = function () { clearTimeout(timer); save(); };
  window.addEventListener("pagehide", function () { C.flushEvents(); });
})();
