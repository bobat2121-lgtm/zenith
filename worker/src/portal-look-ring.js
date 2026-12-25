// The newer look's logos (switch LOOK): the ring round each of them, and the logo of a company whose story came under another key.
//   The ring   the logo's main colour running into its second, or into a lighter tone of the first. It is drawn outside the logo and
//              takes no room, so nothing moves when it appears. The colours are read from the picture the page has loaded, once
//              per logo and page, one logo at a time when the browser has nothing else to do. Until then, and for a picture of
//              letters, the ring has the letters' tint; a logo without a colour, an icon and a logo that cannot be read have
//              silver. The small badge at a picture's corner has none.
//   The logo   logoTries(name, { ticker, picture }) -> the attributes of the picture's box: data-lk, the keys to try when the key
//              the picture names has no logo (logo-names.js). An icon in place of a company's picture names no key at all; the box
//              then says so (data-logo=""), and only a found logo covers the icon.
// portal-shell.js PAGE_JS.logos asks for the index and calls paintLogos; here that one function is replaced.
import { html } from "./portal-html.js";
import { logoKeys } from "./logo-names.js";

export function logoTries(name, { ticker = "", picture = "" } = {}) {
  const drawn = String(picture), own = /data-logo="([^"]+)"/.exec(drawn)?.[1] ?? "";
  const keys = logoKeys(name, { ticker: ticker || "", own });
  if (!keys.length) return "";
  return html` data-lk="${keys.join(" ")}"${own ? "" : html` data-logo=""`}`;
}

const MASK = "linear-gradient(var(--on-logo) 0 0) content-box exclude,linear-gradient(var(--on-logo) 0 0)";
export const RING_STYLE = `
/* the ring round a logo (portal-look-ring.js). --rw its width, --rg the gap; the picture steps in by the ring's own width */
:is(.av,.nu-av,.earn-av){--rw:2.25px;--rg:2px;--r1:var(--ag-1);--r2:var(--ag-2)}.av,.earn-av{margin-left:4px}.ec .nu-av{--rw:1.75px;--rg:1.5px;margin:0 3px 0 4px}
:is(.av,.nu-av,.earn-av)::before{content:"";position:absolute;inset:calc(-1*(var(--rw) + var(--rg)));border-radius:50%;padding:var(--rw);pointer-events:none;background:linear-gradient(140deg,var(--r1),var(--r2));-webkit-mask:${MASK};mask:${MASK}}
${[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `:is(.av,.nu-av,.earn-av):has(>.t${n}){--rt:var(--t${n})}`).join("")}
:is(.av,.nu-av,.earn-av):has(>.mono){--r1:color-mix(in srgb,var(--rt) 84%,var(--on-logo));--r2:color-mix(in srgb,var(--rt) 66%,var(--on-logo))}
`;

// The colours of one picture, from its pixels: hues in 24 parts, each weighed by how much of it there is and how strong it is. Pale,
// grey and near-black pixels do not count. The second colour is at least two parts away and has an eighth of the first one's
// weight. A dark colour is lifted, or it would not show on the card.
export const RING_JS = `  // Logos of the newer look (portal-look-ring.js).
  (function () {
    var own = Object.prototype.hasOwnProperty, SIDE = 64, tones = {}, jobs = [], ctx = null;
    var hues = function (c) {
      var r = c[0] / 255, g = c[1] / 255, b = c[2] / 255, hi = Math.max(r, g, b), lo = Math.min(r, g, b), d = hi - lo, l = (hi + lo) / 2;
      if (!d) return [0, 0, l];
      return [(hi === r ? ((g - b) / d + 6) % 6 : hi === g ? (b - r) / d + 2 : (r - g) / d + 4) / 6, d / (1 - Math.abs(2 * l - 1)), l];
    };
    var hex = function (h, s, l) {
      var a = s * Math.min(l, 1 - l);
      return "#" + [0, 8, 4].map(function (n) {
        var k = (n + h * 12) % 12, v = Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
        return (v < 16 ? "0" : "") + v.toString(16);
      }).join("");
    };
    var clear = function (c) { var x = hues(c); return [x[0], x[1], Math.min(0.75, Math.max(x[2], x[0] > 0.1 && x[0] < 0.55 ? 0.5 : 0.58))]; };
    var pick = function (px) {
      var parts = {}, all = 0;
      for (var i = 0; i < px.length; i += 4) {
        if (px[i + 3] <= 120) continue;
        all++;
        var r = px[i] & 248, g = px[i + 1] & 248, b = px[i + 2] & 248, hi = Math.max(r, g, b), s = hi ? (hi - Math.min(r, g, b)) / hi : 0;
        if (s < 0.28 || hi < 56.1) continue;
        var k = Math.min(23, Math.floor(hues([r, g, b])[0] * 24)), w = s * hi / 255, p = parts[k] || (parts[k] = { k: k, w: 0, r: 0, g: 0, b: 0 });
        p.w += w; p.r += r * w; p.g += g * w; p.b += b * w;
      }
      var list = Object.keys(parts).map(function (k) { return parts[k]; }).sort(function (a, b) { return b.w - a.w; }), one = list[0];
      if (!one || one.w / all < 0.004) return null;
      var two = list.filter(function (p) { var d = Math.abs(p.k - one.k); return Math.min(d, 24 - d) >= 2 && p.w > 0.12 * one.w; })[0];
      var mean = function (p) { return clear([p.r / p.w, p.g / p.w, p.b / p.w]); };
      var a = mean(one), z = two ? mean(two) : [a[0], a[1], Math.min(0.86, a[2] + 0.2)];
      return [hex(a[0], a[1], a[2]), hex(z[0], z[1], z[2])];
    };
    var read = function (img) {
      try {
        if (!ctx) { var c = D.createElement("canvas"); c.width = c.height = SIDE; ctx = c.getContext("2d", { willReadFrequently: true }); }
        var w = img.naturalWidth || SIDE, h = img.naturalHeight || SIDE, f = SIDE / Math.max(w, h);
        ctx.clearRect(0, 0, SIDE, SIDE);
        ctx.drawImage(img, 0, 0, Math.max(1, w * f), Math.max(1, h * f));
        return pick(ctx.getImageData(0, 0, SIDE, SIDE).data);
      } catch (_) { return null; }
    };
    var idle = window.requestIdleCallback ? function (f) { window.requestIdleCallback(f, { timeout: 1500 }); } : function (f) { setTimeout(f, 60); };
    var paint = function (box, c) { box.style.setProperty("--r1", c[0]); box.style.setProperty("--r2", c[1]); };
    var next = function () {
      var t = jobs.shift();
      if (!t) return;
      t.c = read(t.img) || ["var(--ag-1)", "var(--ag-2)"];
      t.img = null;
      t.boxes.forEach(function (b) { paint(b, t.c); });
      if (jobs.length) idle(next);
    };
    var ring = function (box, key, img) {
      var t = own.call(tones, key) ? tones[key] : null;
      if (t && t.c) { paint(box, t.c); return; }
      if (t) { t.boxes.push(box); return; }
      t = tones[key] = { c: null, img: img, boxes: [box] };
      if (jobs.push(t) === 1) idle(next);
    };
    paintLogos = function (pics) {
      Array.prototype.forEach.call(pics, function (p) {
        var box = p.closest("[data-lk]"), keys = [p.getAttribute("data-logo")].concat(box ? box.getAttribute("data-lk").split(" ") : []);
        var k = keys.filter(function (x) { return x && own.call(logoMap, x) && logoMap[x] && logoMap[x].v; })[0], m = k && logoMap[k];
        var pic = p.matches(".pic") ? p : p.querySelector(".pic"), round = pic && pic.parentNode.matches(".av,.nu-av,.earn-av") ? pic.parentNode : null;
        if (!m || !pic) return;
        var img = new Image();
        img.alt = ""; img.decoding = "async";
        img.onload = function () {
          var w = el("span", "lgw"); w.appendChild(img);
          pic.classList.add(m.bg === "self" ? "fit-cover" : m.fit === "wordmark" ? "fit-word" : "fit-mark", "bg-" + (m.bg || "any"));
          pic.appendChild(w);
          requestAnimationFrame(function () { w.classList.add("in"); });
          if (round) ring(round, k, img);
        };
        img.src = "/p/logo/" + encodeURIComponent(k) + "?v=" + encodeURIComponent(m.v);
      });
    };
  })();

`;
