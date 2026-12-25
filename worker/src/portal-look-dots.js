// The newer look's quiet ground: a sheet of small dots behind the page that sways and ripples slowly. One canvas, drawn by
// this script alone, so a page whose script does not run is whole without it. The cards are solid: the dots only ever show
// between them. At most about 24 pictures a second and no timer at all while the page is hidden; with reduced motion one still
// picture. Cheap on an old phone: under 3,000 squares, at most two device pixels to one, no shadow, no gradient, no image.
// Browser source text, inside the page's one function: D and reduce are its own (portal-shell.js PAGE_JS.open).
export const DOTS_JS = `
  // The ground (portal-look-dots.js).
  (function () {
    var c = D.querySelector("canvas.dots"), g = c && c.getContext ? c.getContext("2d") : null;
    if (!g) return;
    var STEP = 41, W = 0, H = 0, dots = [], ink = [], tone = 1, t = 0, last = 0, timer = 0, frame = 0;
    // A dot's ink by its place, the same on every visit: 1 in 29 red, 1 in 15 ember, the rest the plain one.
    var pick = function (n) { var s = Math.sin(n * 127.1 + 11.7) * 43758.5453, h = s - Math.floor(s); return h < 0.035 ? 2 : h < 0.1 ? 1 : 0; };
    var size = function () {
      var ratio = Math.min(window.devicePixelRatio || 1, 2), css = getComputedStyle(D.documentElement);
      W = window.innerWidth; H = window.innerHeight;
      c.width = W * ratio; c.height = H * ratio;
      g.setTransform(ratio, 0, 0, ratio, 0, 0);
      ink = ["--dot", "--ember", "--dot-red"].map(function (n) { return css.getPropertyValue(n).trim(); });
      tone = W < 700 ? 1.1 : 1.6;
      var gap = W < 700 ? 17 : 23, nx = Math.ceil(W * 1.3 / gap), ny = Math.ceil(H * 1.3 / gap);
      dots = [];
      for (var j = 0; j < ny; j++) for (var i = 0; i < nx; i++) dots.push({ x: (i - nx / 2) * gap, y: (j - ny / 2) * gap, k: pick(j * 211 + i) });
    };
    var draw = function () {
      g.clearRect(0, 0, W, H);
      var u = 1 / Math.max(360, Math.min(W, 900));
      for (var i = 0; i < dots.length; i++) {
        var d = dots[i], a = d.x * u, b = d.y * u;
        var f = Math.sin(a * 4.1 + b * 2.3 + t * 0.42) * 0.6 + Math.sin(b * 5.2 - a * 1.7 - t * 0.31) * 0.4, z = 1 + f * 0.13;
        var x = W / 2 + (d.x + Math.sin(b * 3.1 + t * 0.36) * 15) * z, y = H / 2 + (d.y + Math.sin(a * 2.7 + t * 0.29) * 11) * z;
        if (x < -2 || y < -2 || x > W + 2 || y > H + 2) continue;
        var h = (f + 1) / 2, r = 0.7 + h * 0.75;
        g.globalAlpha = Math.min(1, tone * (0.05 + 0.25 * h * h) * (d.k ? 1.7 : 1));
        g.fillStyle = ink[d.k];
        g.fillRect(x - r / 2, y - r / 2, r, r);
      }
      g.globalAlpha = 1;
    };
    var calm = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : { matches: reduce };
    var stop = function () { clearTimeout(timer); cancelAnimationFrame(frame); timer = frame = 0; };
    var next = function () { timer = setTimeout(function () { frame = requestAnimationFrame(step); }, STEP - 8); };
    var step = function (now) {
      t += last ? Math.min(0.1, (now - last) / 1000) : 0;
      last = now;
      draw();
      next();
    };
    var go = function () { stop(); last = 0; if (!D.hidden && !calm.matches) next(); };
    size(); draw(); go();
    D.addEventListener("visibilitychange", go);
    if (calm.addEventListener) calm.addEventListener("change", function () { draw(); go(); });
    // A phone's address bar comes and goes while the reader scrolls: only a real change of size draws the sheet anew.
    var wait = 0;
    window.addEventListener("resize", function () {
      clearTimeout(wait);
      wait = setTimeout(function () { if (window.innerWidth !== W || window.innerHeight > H || window.innerHeight < H - 160) { size(); draw(); } }, 120);
    });
  })();
`;
