// The opening's film (portal-opening.js says when it plays), served as its own file, /s/opening.js (portal-static.js). No page
// carries it, and it is asked for only when it will play. 1.08 seconds on one see-through canvas over the finished page: black, a
// black hole turns, draws in by a third as it comes to face the reader, holds still for a moment and opens past the edges of the
// screen. Its black centre is a window: where the canvas draws nothing the page shows. Nothing of the page is touched or measured.
// Browser source text, for the reason TAB_STATE_JS gives (portal-shell.js). It works with what the head script left in
// window.zenithOpening: cover (the black box over the page), late(), begin(), end() and stop, which it sets.

export const FILM_SECONDS = 1.08;
// More than SLOW_MS between two pictures is a slow one, and after SLOW_MOST of them the canvas gets fewer points. A phone that
// saves power draws every 33 ms and is not slow.
export const SLOW_MS = 40;
const SLOW_MOST = 6;
// The tables before the first picture are worked out in slices of this length, so that a slow device still reads its page.
const SLICE_MS = 30;

const VERT = `#version 300 es
in vec2 a;void main(){gl_Position=vec4(a,0.,1.);}`;
// Colours are premultiplied; alpha 1 hides the page. Lengths are in hole radii unless they say otherwise.
const FRAG = `#version 300 es
precision highp float;precision highp int;
uniform vec2 uRes;            // the canvas in device pixels
uniform float uPx;            // device pixels to one css pixel
uniform sampler2D uLens,uDisc; // the bent light's paths, and the disc's threads (lens() and disc() in the script)
uniform vec3 uH;              // the hole: centre and radius in css pixels, y down
uniform float uInc,uRev;      // tilt of the disc (0.2 from above, 1.55 edge on), its outer edge
uniform float uSpin,uRace;    // how far the disc and its racing light have turned
uniform float uRoll,uLobe;     // turn of the whole picture, how strongly the racing light shows: the same throughout
uniform float uGain,uThin,uNear; // light; how much of the wide disc is left, from uNear outwards
uniform float uFine,uSoft;     // the finest threads; the knots kept from breaking into beads
uniform float uVeil,uRim;      // black in the window; the shade under its rim
uniform float uMove,uWide;     // the ring's softness along its movement; its width at the start, in device pixels
out vec4 O_;
const float TAU=6.28318531,PI=3.14159265,BCRIT=2.5980762; // BCRIT: the radius of the hole's shadow
const vec3 PAGE=vec3(.0941,.0902,.0863); // the page's own background
const vec3 E1=vec3(.29,.055,.039),E2=vec3(.769,.227,.196),E3=vec3(.941,.541,.275),E4=vec3(1.,.839,.627),E5=vec3(1.,.965,.91); // deep red, red, orange, gold, white
vec3 emberRamp(float l){l=clamp(l,0.,1.);vec3 c=mix(vec3(0.),E1,min(1.,l/.18));c=mix(c,E2,clamp((l-.18)/.27,0.,1.));c=mix(c,E3,clamp((l-.45)/.27,0.,1.));c=mix(c,E4,clamp((l-.72)/.18,0.,1.));return mix(c,E5,clamp((l-.9)/.1,0.,1.));}
float h21(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
vec3 heat_(float t){vec3 c=mix(vec3(.42,.03,.004),vec3(1.,.31,.05),smoothstep(.2,.60,t));c=mix(c,vec3(1.,.80,.52),smoothstep(.52,.86,t));c=mix(c,vec3(1.,.96,.90),smoothstep(.84,1.02,t));return mix(c,vec3(.74,.87,1.14),smoothstep(1.02,1.5,t));}
float lut_(float b,float ph){float s=b<BCRIT?.5-.5*pow((BCRIT-b)/BCRIT,.33333333):.5+.5*pow(min(1.,(b-BCRIT)/(64.-BCRIT)),.33333333);return texture(uLens,vec2((s*639.+.5)/640.,(clamp(ph/9.42477796,0.,1.)*383.+.5)/384.)).r;}
float lane_(float k,float th,float spin){k=mod(k,208.);float rl=3.*exp((k+.5)/208.*2.68557731);return textureLod(uDisc,vec2((th-sqrt(.5/(rl*rl*rl))*spin)/TAU,(k+.5)/416.),0.).r;}
vec4 disc_(float ph,float b,vec2 e,vec2 I){
 float u=lut_(b,ph),r=1./max(u,.004),cp=cos(ph),sp=sin(ph),y=sp*e.y*I.y-cp*I.x,x=sp*e.x,l=208.*log(max(r,.5)/3.)/2.68557731,w=fwidth(l);
 if(r<3.||r>uRev)return vec4(0.);
 float th=atan(y,x),m=textureLod(uDisc,vec2(.5,(208.+clamp(mod(l,208.),.5,207.5))/416.),0.).r;m=mix(m,.13,smoothstep(5.,26.,w));float v=m,thin=smoothstep(3.4,1.1,w);
 if(thin>0.){float j=l-.5,k=floor(j);v=mix(m,mix(lane_(k,th,uSpin),lane_(k+1.,th,uSpin),smoothstep(0.,1.,j-k)),thin);}
 float g=sqrt(max(0.,1.-1.5/r))/(1.+sqrt(.5/(r*r*r))*b*e.x*I.x),E=pow(3.3/r,2.15)*smoothstep(3.,3.5,r)*1.25,Q=E*g*g*g;
 vec3 c=heat_(pow(E,.27)*g*1.05),ash=vec3(.52,.68,1.);c=mix(c,ash*dot(c,vec3(.3,.5,.2)),.9*smoothstep(6.,13.,r));
 c*=Q*(1.4*smoothstep(7.2,3.1,r)+.03+3.1*v*v+.5*v);
 c*=smoothstep(uRev,uRev*.8,r)*smoothstep(90.,30.,w);
 return vec4(c,.997*smoothstep(3.,3.3,r)*smoothstep(uRev,uRev*.7,r)*smoothstep(90.,30.,w));}
// two bright crests that race round the disc: a sharp head, a long tail. The light bends them over the top with the rest
float crest(float ph,float b,vec2 e,vec2 I){float r=1./max(lut_(b,ph),.004),cp=cos(ph),sp=sin(ph),th=atan(sp*e.y*I.y-cp*I.x,sp*e.x),f=fract((2.*th+2.3*log(max(r,1.)/3.))/TAU-uRace);
 float v=smoothstep(.15,.84,f);v=v*v*v*(1.-smoothstep(.82,1.,f));float g=mix(1.,.40+1.75*v*(1.+1.2*max(0.,e.x)),uLobe);
 // hot knots: short strokes on fourteen thin tracks, the inner ones faster. One finer than a pixel is spread over it
 float l=log(max(r,3.)/3.15)*11.,px=uSoft*fwidth(l),j=floor(l),q=l-j-.5;if(j>=0.&&j<14.){float w=fract((th/TAU+.618*j)*2.-uRace*(1.22-.05*j)+.37*j*j),head=smoothstep(.90,1.,w),k=pow(w,8.)*(1.-head*head),fat=.30*(1.-.75*head),f2=sqrt(fat*fat+px*px);g+=uLobe*k*(6.-.2*j)*fat/f2*exp(-q*q/(f2*f2));}
 // as the hole grows, finer threads inside every thread, only where the picture has room for them, so that it never is a blurred wall
 float m=208.*5.*log(max(r,3.)/3.)/2.68557731-.5,fine=uFine*smoothstep(.75,.3,fwidth(m));
 if(fine>0.&&r<uRev){float k=floor(m),z=smoothstep(0.,1.,m-k);
  float a=lane_(k,th+k*2.4,uSpin*.22),c=lane_(k+1.,th+(k+1.)*2.4,uSpin*.22);g*=mix(1.,.10+4.6*mix(a,c,z),fine);}
 return g;}
vec4 paint(vec2 p){
 vec2 I=vec2(sin(uInc),cos(uInc)),v=(p-uH.xy)/uH.z;v.y=-v.y;float cr=cos(uRoll),sr=sin(uRoll);v=vec2(v.x*cr+v.y*sr,v.y*cr-v.x*sr);
 float b=max(length(v),1e-4);vec2 e=v/b;float ph=atan(-I.y,e.y*I.x);ph+=ph<0.?PI:0.;
 vec4 A=disc_(ph,b,e,I),B=disc_(ph+PI,b,e,I);A.rgb*=crest(ph,b,e,I);B.rgb*=crest(ph+PI,b,e,I);float dp=uH.z*uPx;
 float thin=mix(uThin,1.,smoothstep(uNear,2.9,b));A.rgb*=thin;B.rgb*=thin;
 // the ring round the window: soft outwards only, so the window's edge stays clean
 float wide=max(1.,min(dp,uWide*pow(max(dp/uWide,1.),.35))/70.),gr=.86/(1.+.19*e.x*I.x),rg=(b-2.607)*dp/wide;rg/=rg>0.?1.+uMove*uPx/wide:1.;
 vec3 C=heat_(.98*gr)*gr*gr*gr*1.7*exp(-rg*rg*1.3)*smoothstep(3.2,5.,uRev);
 vec3 col=A.rgb+(1.-A.a)*(B.rgb*1.15+(1.-B.a)*C);col=pow(1.-exp(-col*uGain),vec3(.4545));
 vec3 k=emberRamp(dot(col,vec3(.45,.4,.15)));float lit=max(k.r,max(k.g,k.b));
 float inside=1.-smoothstep(BCRIT-1.5/dp,BCRIT+1.5/dp,b),veil=max(uVeil,uRim*pow(smoothstep(.62,1.,b/BCRIT),2.)),a=max(lit,max(inside*veil,1.-(1.-A.a)*(1.-B.a)));
 return vec4(k,a)+vec4(PAGE*.16,1.)*mix(1.,uVeil,inside)*(1.-a);}
void main(){vec2 p=vec2(gl_FragCoord.x,uRes.y-gl_FragCoord.y)/uPx;O_=paint(p);O_.rgb+=(h21(gl_FragCoord.xy*.71)-.5)/255.*O_.a;O_=clamp(O_,0.,1.);O_.rgb=min(O_.rgb,vec3(O_.a));}`;

export const FILM_JS = `(() => {
"use strict";
const O = window.zenithOpening, D = document;
if (!O) return; // over before this file came: nothing starts late
const canvas = D.createElement("canvas"), at = {}; // at: where the shader's settings are
let gl, program, paint, W = 0, H = 0, inner = "", quality = 1, timer = 0, frame = 0;

const mix = (a, b, t) => a + (b - a) * t, part = (a, b, t) => Math.min(1, Math.max(0, (t - a) / (b - a))), ss = (a, b, t) => { const x = part(a, b, t); return x * x * (3 - 2 * x); };

// The phone turned round, or the window resized, while it plays: over. (Some browsers send the event with no change of size.)
const windowSize = () => window.innerWidth + "x" + window.innerHeight, resized = () => { if (windowSize() !== inner) O.end(); };
O.stop = () => {
  clearTimeout(timer); cancelAnimationFrame(frame);
  canvas.removeEventListener("webglcontextlost", O.end); window.removeEventListener("resize", resized);
  const lose = gl && gl.getExtension("WEBGL_lose_context");
  if (lose) lose.loseContext();
  gl = paint = null;
};
// One step of the work before the first picture. The page and a tap get their turn between two steps, and none is taken once it is
// too late to begin.
const run = (f) => { try { if (!O.late()) f(); } catch (_) { O.end(); } }, next = (f, ms = 0) => { timer = setTimeout(run, ms, f); };
// A longer piece of work, in slices: it stops at a yield when its time is up and goes on in the next step.
const slices = (work, then) => next(() => {
  const to = performance.now() + ${SLICE_MS};
  do { if (work.next().done) { next(then); return; } } while (performance.now() < to);
  slices(work, then);
});

// Light round a black hole: u'' + u = 1.5 u^2, solved once for 640 paths of light and kept as a table.
const lens = function* () {
  const BC = Math.sqrt(27) / 2, BM = 64, NB = 640, NP = 384, SUB = 4, h = 3 * Math.PI / (NP - 1) / SUB, f = (u) => 1.5 * u * u - u, T = new Float32Array(NB * NP);
  for (let i = 0; i < NB; i++) {
    const s = (i || .35) / (NB - 1), q = Math.abs(s - .5) * 2, b = s < .5 ? BC - BC * q ** 3 : BC + (BM - BC) * q ** 3;
    let u = 0, v = 1 / Math.max(b, 1e-3), end = 0;
    for (let j = 0; j < NP; j++) {
      T[j * NB + i] = end || u;
      for (let k = 0; k < SUB && !end; k++) {
        const a1 = f(u), v2 = v + h / 2 * a1, a2 = f(u + h / 2 * v), v3 = v + h / 2 * a2, a3 = f(u + h / 2 * v2), v4 = v + h * a3, a4 = f(u + h * v3);
        u += h / 6 * (v + 2 * v2 + 2 * v3 + v4); v += h / 6 * (a1 + 2 * a2 + 2 * a3 + a4);
        if (u > 1.3) end = 1.3; else if (u < -.004) end = -.02;
      }
    }
    yield;
  }
  texture(0, gl.R16F, NB, NP, gl.FLOAT, T, gl.CLAMP_TO_EDGE);
};
// The disc: 208 threads, each with its own light round the ring, and under them the mean of each for where they are too fine to draw.
const disc = function* () {
  const WD = 2048, LN = 208, R0 = 3, LG = Math.log(44 / R0), TA = Math.PI * 2, bytes = new Uint8Array(WD * LN * 2), V = new Float32Array(WD * LN), M = new Float32Array(LN), wide = [];
  let q = 11;
  const rnd = () => (q = (q * 16807) % 2147483647) / 2147483647, items = [...Array(150)].map(() => ({ g: 1 + Math.round(rnd() ** 1.5 * 98), a: rnd() }));
  q = 7;
  for (let l = 0; l < LN; l++) wide.push(rnd());
  const soft = (l, n) => { const x = l / n, i = Math.floor(x), f = x - i, e = f * f * (3 - 2 * f); return wide[i % LN] * (1 - e) + wide[(i + 1) % LN] * e; };
  for (let l = 0; l < LN; l++) {
    const base = (.05 + .62 * rnd() ** 3.2) * (.18 + 1.15 * soft(l + 40, 11) ** 1.6), n1 = 1 + (rnd() * 3 | 0), n2 = 3 + (rnd() * 6 | 0), p1 = rnd() * TA, p2 = rnd() * TA;
    for (let x = 0; x < WD; x++) V[l * WD + x] = base * (.62 + .26 * Math.sin(x / WD * TA * n1 + p1) + .12 * Math.sin(x / WD * TA * n2 + p2));
    yield;
  }
  for (const it of items) {
    const c = LN * Math.log(3.6 * Math.pow(17 / 3.6, (100 - it.g) / 99) / R0) / LG + (rnd() - .5) * 5, len = 420 + it.g * 9, amp = .42 + it.g / 190, at = it.a * WD | 0;
    for (let d = -1; d <= 1; d++) {
      const l = Math.round(c) + d, w = d ? .3 : 1;
      if (l < 0 || l >= LN) continue;
      for (let k = 0; k < len; k++) { const o = l * WD + (at - k + WD * 4) % WD, v = amp * w * Math.pow(1 - k / len, 2.2) * (1 - Math.exp(-k / 26)); if (v > V[o]) V[o] = v; }
    }
    yield;
  }
  for (let l = 0; l < LN; l++) { let a = 0; for (let x = 0; x < WD; x += 4) a += V[l * WD + x]; M[l] = a / WD * 4; }
  yield;
  for (let l = 0; l < LN; l++) { let a = 0, n = 0; for (let k = -5; k <= 5; k++) if (l + k >= 0 && l + k < LN) { a += M[l + k]; n++; } bytes.fill(255 * a / n, (LN + l) * WD, (LN + l + 1) * WD); }
  for (let l = 0; l < LN; l++) { for (let i = l * WD; i < (l + 1) * WD; i++) bytes[i] = Math.min(255, V[i] * 255); yield; }
  texture(1, gl.R8, WD, LN * 2, gl.UNSIGNED_BYTE, bytes, gl.REPEAT);
};
const texture = (n, kind, w, h, type, data, wrap) => {
  gl.activeTexture(gl.TEXTURE0 + n);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texImage2D(gl.TEXTURE_2D, 0, kind, w, h, 0, gl.RED, type, data);
  for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
};

const points = () => {
  const d = Math.min(window.devicePixelRatio || 1, 2) * quality;
  canvas.width = Math.round(W * d); canvas.height = Math.round(H * d);
  gl.viewport(0, 0, canvas.width, canvas.height); gl.uniform2f(at.uRes, canvas.width, canvas.height); gl.uniform1f(at.uPx, canvas.width / W);
};
// The film for a screen of this size: paint(t), t in seconds.
const make = () => {
  const cx = W / 2, cy = H * .47, big = Math.min(H * .085, W * .152), px = Math.min(window.devicePixelRatio || 1, 2) * quality;
  // TURN: it starts to draw in, quick at first and at rest at the end, and turns to face the reader. OPEN: a breath later it lets
  // go. s0, s1, s2: its size at the start, at its smallest, and when its window is past the corners of the screen.
  const TURN = .5, IN = .3, OPEN = TURN + IN + .02, OUT = .25, s0 = big * 1.05, s1 = s0 * .65, s2 = Math.hypot(cx, Math.max(cy, H - cy)) / 2.598 * 1.04;
  const grow = Math.log(s2 / s1), small = Math.log(s1 / s2), dark = Math.log(Math.min(.48, Math.max(.37, 2.2 * s1 / s2)));
  const size = (t) => t < OPEN ? big * (1 + .05 * ss(0, .7, t + .2)) * (1 - .35 * (1 - (1 - part(TURN, TURN + IN, t)) ** 2.4)) : s1 * Math.exp(grow * ((t - OPEN) / OUT) ** 1.15);
  gl.uniform1f(at.uWide, big * px * 1.05);
  return (t) => {
    gl.clear(gl.COLOR_BUFFER_BIT);
    const x = Math.max(0, (t - OPEN) / OUT);
    if (x > 1.001) return; // the last light has left the screen
    // clock: the disc already turns when the film begins. open: its size against its own last size. fall: the wide disc goes dark
    // before it can fill the screen, the ring does not.
    const clock = t + .2, z = size(t), turn = ss(TURN, TURN + IN, t), open = x > 0 ? z / s2 : 0, fall = x > 0 ? ss(small, dark, Math.log(open)) : 0;
    gl.uniform3f(at.uH, cx, cy, z);
    gl.uniform1f(at.uInc, mix(1.3, .2, turn)); gl.uniform1f(at.uRev, mix(11, 6.8, turn));
    gl.uniform1f(at.uSpin, 30 + 46 * clock + 30 * turn * turn); gl.uniform1f(at.uRace, 2.7 * clock + .1 + .5 * turn * turn);
    gl.uniform1f(at.uGain, 1.35 * ss(.19, .33, clock) ** 2 * (1 + .3 * turn));
    gl.uniform1f(at.uThin, mix(1, .34, turn) * mix(1, .045, fall)); gl.uniform1f(at.uNear, mix(4.6, 3.7, fall));
    gl.uniform1f(at.uFine, ss(1, 1.45, z / big) * ss(118, 205, z * px)); gl.uniform1f(at.uSoft, ss(TURN, TURN + .1, t));
    gl.uniform1f(at.uVeil, 1 - ss(.31, .46, open)); gl.uniform1f(at.uRim, .55 * (1 - ss(.55, 1, open)));
    gl.uniform1f(at.uMove, x > 0 ? .5 * (z - size(t - 1 / 60)) * 2.6 * ss(0, .3, x) : 0); // css pixels to a picture
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
};

const play = (from) => {
  const c = O.cover.getBoundingClientRect();
  if (c.width !== W || c.height !== H) { first(); return; } // another size since the first picture was drawn
  if (!O.begin()) return;
  inner = windowSize(); window.addEventListener("resize", resized);
  O.cover.style.background = "none"; // the first picture is there, and it hides the page as the cover did
  let t = 0, last = from, slow = 0;
  const step = (now) => {
    try {
      const dt = now - last;
      last = now;
      if (dt > ${SLOW_MS} && ++slow > ${SLOW_MOST} && quality > .6) { quality *= .72; slow = 0; points(); }
      t += Math.min(dt, 50) / 1000; // a hitch pauses the film, it never skips a part
      if (t >= ${FILM_SECONDS}) { O.end(); return; }
      paint(t);
      frame = requestAnimationFrame(step);
    } catch (_) { O.end(); }
  };
  frame = requestAnimationFrame(step);
};
// The first picture, at its full size, under the black that is still there: reading one point of it waits until it is truly drawn.
// Then two pictures of the browser's own, in which the page is laid out and painted, and only then the clock starts.
const first = () => {
  const c = O.cover.getBoundingClientRect();
  W = c.width; H = c.height;
  points(); paint = make(); paint(0);
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
  O.cover.appendChild(canvas);
  frame = requestAnimationFrame(() => { frame = requestAnimationFrame((now) => run(() => play(now))); });
};
const ready = (ext) => {
  // The page's own scripts first: they stand at its end. The shader is asked for early and looked at only when it is made.
  if (D.readyState === "loading" || (ext && !gl.getProgramParameter(program, ext.COMPLETION_STATUS_KHR))) { next(() => ready(ext), 8); return; }
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error("shader");
  gl.useProgram(program);
  for (let i = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i--;) { const name = gl.getActiveUniform(program, i).name; at[name] = gl.getUniformLocation(program, name); }
  gl.uniform1i(at.uLens, 0); gl.uniform1i(at.uDisc, 1);
  gl.uniform1f(at.uRoll, -.32 - Math.PI * 2); gl.uniform1f(at.uLobe, .9);
  const a = gl.getAttribLocation(program, "a");
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
  next(first);
};
// At once, before the page has all come: the first time on a device the shader takes the longest of all.
run(() => {
  canvas.style.cssText = "position:absolute;left:0;top:0;width:100%;height:100%;display:block";
  canvas.addEventListener("webglcontextlost", O.end);
  gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, powerPreference: "high-performance" });
  if (!gl) { O.end(); return; }
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  const ext = gl.getExtension("KHR_parallel_shader_compile");
  program = gl.createProgram();
  for (const [kind, text] of [[gl.VERTEX_SHADER, ${JSON.stringify(VERT)}], [gl.FRAGMENT_SHADER, ${JSON.stringify(FRAG)}]]) { const s = gl.createShader(kind); gl.shaderSource(s, text); gl.compileShader(s); gl.attachShader(program, s); }
  gl.linkProgram(program);
  slices(lens(), () => slices(disc(), () => ready(ext)));
});
})();
`;

// The file's version in its address, worked out from its text (FNV-1a), so a changed film can never keep an old address.
const versionOf = (text) => { let h = 0x811c9dc5; for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193); return (h >>> 0).toString(16).padStart(8, "0"); };
export const FILM_PATH = "/s/opening.js";
export const FILM_URL = `${FILM_PATH}?v=${versionOf(FILM_JS)}`;
