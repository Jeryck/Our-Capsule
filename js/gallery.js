/* gallery.js — nostalgic film-strip gallery with a full-screen viewer.
   Photos come from config.gallery.photos: [{ src, caption, date }]. Frames "develop" as they scroll into view.
   Viewer: tap a frame; swipe, arrow keys or buttons to move; Esc / × / backdrop to close. */
(function () {
  "use strict";
  var screens = (window.CapsuleScreens = window.CapsuleScreens || {});
  var $ = function (s) { return document.querySelector(s); };
  var TILTS = [-1.4, 1.1, -0.7, 1.6, -1.1, 0.8];
  var GAP = 18;
  var api, G, photos = [], frames = [], io = null, ticking = false;
  var strip, track, prevBtn, nextBtn, countEl, hintEl, noteEl, cont;
  var lb = { el: null, img: null, cap: null, count: null, prev: null, next: null, close: null, fig: null, index: 0, opener: null, open: false, x: 0, y: 0, down: false };

  function el(tag, cls) { var e = document.createElement(tag); if (cls) e.className = cls; return e; }

  /* ---------- film strip ---------- */
  function build() {
    photos.forEach(function (p, i) {
      var fig = el("figure", "frame"); fig.setAttribute("role", "listitem"); fig.style.setProperty("--tilt", TILTS[i % TILTS.length] + "deg");
      var btn = el("button", "frame-btn"); btn.type = "button";
      btn.setAttribute("aria-label", "Open photo " + (i + 1) + (p.caption ? ": " + p.caption : ""));
      var ph = el("span", "film-photo");
      var img = document.createElement("img");
      img.alt = p.caption || ("Photo " + (i + 1)); img.decoding = "async"; img.draggable = false;
      img.loading = i < 2 ? "eager" : "lazy"; img.src = p.src;
      img.addEventListener("error", function () { fig.classList.add("broken"); btn.disabled = true; btn.setAttribute("aria-label", "Photo unavailable"); });
      ph.appendChild(img); btn.appendChild(ph);
      var cap = el("span", "film-cap"); cap.textContent = p.caption || ""; btn.appendChild(cap);
      if (p.date) { var d = el("span", "film-date"); d.textContent = p.date; btn.appendChild(d); }
      btn.addEventListener("click", function () { openLb(i, btn); });
      fig.appendChild(btn); track.appendChild(fig); frames.push(fig);
    });
  }
  function observe() {
    if (!("IntersectionObserver" in window)) { frames.forEach(function (f) { f.classList.add("developed"); }); return; }
    if (io) io.disconnect();
    io = new IntersectionObserver(function (entries) {
      var k = 0;
      entries.forEach(function (e) {
        if (!e.isIntersecting) return;
        var img = e.target.querySelector("img"); if (img) img.style.transitionDelay = (k * 180) + "ms";
        e.target.classList.add("developed"); io.unobserve(e.target); k++;
      });
    }, { root: track, threshold: 0.4 });
    frames.forEach(function (f) { if (!f.classList.contains("developed")) io.observe(f); });
  }
  // The frame the strip is "on": the centered one on phones, the leftmost one when frames snap to the start (wide screens).
  function nearest() {
    var atStart = (getComputedStyle(frames[0]).scrollSnapAlign || "").indexOf("start") === 0;
    if (atStart && track.scrollLeft >= track.scrollWidth - track.clientWidth - 2) return frames.length - 1;
    var c = atStart ? track.scrollLeft + parseFloat(getComputedStyle(track).paddingLeft) + frames[0].offsetWidth / 2 : track.scrollLeft + track.clientWidth / 2;
    var best = 0, bd = Infinity;
    frames.forEach(function (f, i) { var d = Math.abs(f.offsetLeft + f.offsetWidth / 2 - c); if (d < bd) { bd = d; best = i; } });
    return best;
  }
  function updateCount() {
    ticking = false; if (!frames.length) return;
    var i = nearest();
    countEl.textContent = (i + 1) + " / " + frames.length;
    prevBtn.disabled = i === 0; nextBtn.disabled = i === frames.length - 1;
  }
  function scrollByFrame(dir) {
    var step = frames[0].offsetWidth + GAP;
    track.scrollBy({ left: dir * step, behavior: api.reduce ? "auto" : "smooth" });
  }

  /* ---------- viewer ---------- */
  function showLb(i) {
    var p = photos[i]; lb.index = i;
    lb.fig.classList.remove("swap"); void lb.fig.offsetWidth; lb.fig.classList.add("swap");
    lb.img.src = p.src; lb.img.alt = p.caption || ("Photo " + (i + 1));
    lb.cap.textContent = [p.caption, p.date].filter(Boolean).join("  ·  ");
    lb.count.textContent = (i + 1) + " / " + photos.length;
    lb.prev.disabled = i === 0; lb.next.disabled = i === photos.length - 1;
    [i - 1, i + 1].forEach(function (j) { if (photos[j]) { (new Image()).src = photos[j].src; } });
  }
  function openLb(i, opener) {
    lb.opener = opener || null; lb.open = true;
    showLb(i); lb.el.hidden = false; lb.close.focus({ preventScroll: true });
  }
  function closeLb() {
    if (!lb.open) return;
    lb.open = false; lb.el.hidden = true; lb.img.removeAttribute("src");
    var f = frames[lb.index]; if (f) f.scrollIntoView({ inline: "center", block: "nearest", behavior: "auto" });
    if (lb.opener) lb.opener.focus({ preventScroll: true });
    updateCount();
  }
  function step(dir) { var j = lb.index + dir; if (j >= 0 && j < photos.length) showLb(j); }
  function initLightbox() {
    lb.el = $("#lightbox"); lb.img = $("#lb-img"); lb.cap = $("#lb-cap"); lb.count = $("#lb-count");
    lb.prev = $("#lb-prev"); lb.next = $("#lb-next"); lb.close = $("#lb-close"); lb.fig = $("#lb-fig");
    lb.close.addEventListener("click", closeLb);
    lb.prev.addEventListener("click", function () { step(-1); });
    lb.next.addEventListener("click", function () { step(1); });
    lb.el.addEventListener("click", function (e) {
      if (lb.dragged) { lb.dragged = false; return; } // a swipe that ends on the backdrop is not a tap
      if (e.target === lb.el) closeLb();
    });
    lb.el.addEventListener("pointerdown", function (e) { lb.down = true; lb.dragged = false; lb.x = e.clientX; lb.y = e.clientY; });
    lb.el.addEventListener("pointerup", function (e) {
      if (!lb.down) return; lb.down = false;
      var dx = e.clientX - lb.x, dy = e.clientY - lb.y;
      lb.dragged = Math.hypot(dx, dy) > 10;
      if (Math.abs(dx) > 50 && Math.abs(dy) < 90) step(dx < 0 ? 1 : -1);
    });
    lb.el.addEventListener("pointercancel", function () { lb.down = false; });
    lb.el.addEventListener("dragstart", function (e) { e.preventDefault(); }); // no native image dragging while swiping
    document.addEventListener("keydown", function (e) {
      if (!lb.open) return;
      if (e.key === "Escape") closeLb();
      else if (e.key === "ArrowRight") step(1);
      else if (e.key === "ArrowLeft") step(-1);
      else if (e.key === "Tab") { // keep focus inside the viewer
        var f = [lb.close, lb.prev, lb.next].filter(function (b) { return !b.disabled; });
        var i = f.indexOf(document.activeElement);
        e.preventDefault(); f[(i + (e.shiftKey ? f.length - 1 : 1)) % f.length].focus();
      }
    });
  }

  screens.gallery = {
    init: function (a) {
      api = a; G = api.cfg.gallery || {};
      photos = (G.photos || []).filter(function (p) { return p && p.src; });
      strip = $("#filmstrip"); track = $("#film-track"); prevBtn = $("#film-prev"); nextBtn = $("#film-next");
      countEl = $("#film-count"); hintEl = $("#film-hint"); noteEl = $("#gallery-note"); cont = $("#gallery-continue");
      $("#gallery-eyebrow").textContent = G.eyebrow || ""; $("#gallery-title").textContent = G.title || "";
      hintEl.textContent = G.hint || ""; cont.textContent = G.continueLabel || "Continue";
      cont.addEventListener("click", api.next);
      initLightbox();
      if (!photos.length) {
        strip.hidden = true; hintEl.hidden = true; countEl.hidden = true;
        noteEl.textContent = "No photos have been added yet."; noteEl.hidden = false;
        return;
      }
      build();
      prevBtn.addEventListener("click", function () { scrollByFrame(-1); });
      nextBtn.addEventListener("click", function () { scrollByFrame(1); });
      track.addEventListener("scroll", function () { if (!ticking) { ticking = true; requestAnimationFrame(updateCount); } }, { passive: true });
      window.addEventListener("resize", updateCount);
    },
    enter: function () { if (frames.length) { observe(); updateCount(); } },
    leave: function () { closeLb(); },
    reset: function () {
      closeLb(); if (io) io.disconnect();
      frames.forEach(function (f) { f.classList.remove("developed"); var i = f.querySelector("img"); if (i) i.style.transitionDelay = ""; });
      if (track) track.scrollLeft = 0;
    }
  };
})();
