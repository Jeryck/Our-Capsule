/* sky.js — twinkling starfield + occasional shooting star on #sky.
   DPR-capped, pauses when the tab is hidden, respects reduced-motion. */
(function () {
  "use strict";
  var canvas = document.getElementById("sky");
  if (!canvas || !canvas.getContext) return;
  var ctx = canvas.getContext("2d");
  var reduce = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  var stars = [], shooting = null, w = 0, h = 0, dpr = 1, raf = 0, last = 0, nextShot = 6000;

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = window.innerWidth; h = window.innerHeight;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    var count = Math.round(Math.min(220, Math.max(70, (w * h) / 9000)));
    stars = [];
    for (var i = 0; i < count; i++) {
      stars.push({
        x: Math.random() * w, y: Math.random() * h,
        r: Math.random() * 1.3 + 0.25, a: Math.random() * 0.6 + 0.25,
        s: Math.random() * 1.6 + 0.4, p: Math.random() * Math.PI * 2,
        warm: Math.random() < 0.25
      });
    }
    draw(0);
  }

  function draw(t) {
    // canvas is transparent; page background (CSS) supplies the gradient
    ctx.clearRect(0, 0, w, h);
    for (var i = 0; i < stars.length; i++) {
      var s = stars[i];
      var tw = reduce ? 1 : 0.55 + 0.45 * Math.sin(t / 1000 * s.s + s.p);
      ctx.globalAlpha = s.a * tw;
      ctx.fillStyle = s.warm ? "#ffe6b0" : "#eaf0ff";
      ctx.beginPath(); ctx.arc(s.x, s.y, s.r, 0, 6.2832); ctx.fill();
      if (s.r > 1.1) { // soft glow on bigger stars
        ctx.globalAlpha = s.a * tw * 0.18;
        ctx.beginPath(); ctx.arc(s.x, s.y, s.r * 3.2, 0, 6.2832); ctx.fill();
      }
    }
    if (shooting) {
      var k = shooting;
      var g = ctx.createLinearGradient(k.x, k.y, k.x - k.vx * 9, k.y - k.vy * 9);
      g.addColorStop(0, "rgba(255,244,214,.95)"); g.addColorStop(1, "rgba(255,244,214,0)");
      ctx.globalAlpha = Math.max(0, k.life);
      ctx.strokeStyle = g; ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.moveTo(k.x, k.y); ctx.lineTo(k.x - k.vx * 9, k.y - k.vy * 9); ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  function frame(t) {
    var dt = t - last; last = t;
    if (!reduce) {
      nextShot -= dt;
      if (!shooting && nextShot <= 0) {
        shooting = { x: Math.random() * w * 0.7 + w * 0.1, y: Math.random() * h * 0.3, vx: 7 + Math.random() * 3, vy: 3 + Math.random() * 2, life: 1 };
        nextShot = 9000 + Math.random() * 9000;
      }
      if (shooting) { shooting.x += shooting.vx; shooting.y += shooting.vy; shooting.life -= 0.014; if (shooting.life <= 0) shooting = null; }
    }
    draw(t);
    raf = requestAnimationFrame(frame);
  }

  function start() { if (!raf && !reduce) { last = performance.now(); raf = requestAnimationFrame(frame); } }
  function stop() { if (raf) { cancelAnimationFrame(raf); raf = 0; } }

  var rt; window.addEventListener("resize", function () { clearTimeout(rt); rt = setTimeout(resize, 150); });
  document.addEventListener("visibilitychange", function () { document.hidden ? stop() : start(); });
  resize(); start();
})();
