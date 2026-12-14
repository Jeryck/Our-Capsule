/* envelope.js — the shared "cinematic envelope opening" used by the voice and letter screens.
   open(): cracks the seal, lifts the flap, raises the letter, then fades the envelope away.
   Resolves when the envelope stage is ready to be replaced by the content. */
(function () {
  "use strict";
  window.EnvelopeFx = {
    open: function (env, stage, reduce) {
      return new Promise(function (resolve) {
        env.classList.add("opening"); env.disabled = true; stage.classList.add("busy");
        var t = reduce ? [150, 300] : [1900, 2450];
        setTimeout(function () {
          stage.classList.add("away");
          setTimeout(resolve, t[1] - t[0]);
        }, t[0]);
      });
    },
    reset: function (env, stage) {
      env.classList.remove("opening"); env.disabled = false;
      stage.classList.remove("busy", "away"); stage.hidden = false;
    }
  };
})();
