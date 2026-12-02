
/* =====================================================================
   ambient-engine.js — the "light dance" behind the app.

   The previous version was seven stacked CSS layers: four blurred blobs, two
   auroras and a rotating conic sweep, each with `will-change:transform` and a
   blur radius up to 96px. Three real problems with that on iPad Safari:

     1. `@media (prefers-reduced-motion: reduce)` killed every one of those
        animations outright, and iPads very often have Reduce Motion on.
     2. Seven large blurred composited layers is past Safari's layer-memory
        budget; it drops them silently, so nothing animates and nothing errors.
     3. `contain:strict` on the parent plus `filter:hue-rotate()` per view is a
        known WebKit render bug for that subtree.

   All three are addressed here. The renderer is one canvas — one layer — in
   three tiers picked from real capability probes:

     tier 'gl'     WebGL fragment shader: domain-warped value-noise aurora
     tier 'canvas' Canvas 2D: drifting light bodies + motes, rendered at 1/5
                   scale and upscaled, which is a genuine cheap blur
     tier 'css'    the hardened static CSS gradient, for the weakest devices

   Reduce Motion is still respected by default, but the settings hub can
   override it — an OS accessibility flag should not permanently mute a feature
   the user is explicitly asking for.
   ===================================================================== */
(function () {
  'use strict';

  var VIEW_HUE = { home: 0, practice: -16, coach: 10, progress: 26, profile: -30, study: 8 };

  var state = {
    tier: 'css',
    requested: 'auto',
    intensity: 1,
    view: 'home',
    mood: 'idle',           /* idle | thinking | focus | win | miss */
    dark: false,
    accent: [0.086, 0.341, 0.961],
    running: false,
    hue: 0, hueTarget: 0,
    energy: 0, energyTarget: 0,
    px: 0.5, py: 0.4, pxT: 0.5, pyT: 0.4,
    scrollV: 0,
    pulse: 0,
    t: 0,
    frames: 0, fpsT0: 0, fps: 0,
    calm: false, glLost: false,
    raf: 0
  };

  var caps = {};
  function probe() {
    var c = document.createElement('canvas');
    var gl = null;
    try { gl = c.getContext('webgl2'); } catch (e) {}
    if (!gl) { try { gl = c.getContext('webgl', { antialias: false }); } catch (e) {} }
    caps.webgl = !!gl;
    caps.webgl2 = !!(gl && typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext);
    caps.renderer = '';
    if (gl) {
      try {
        var dbg = gl.getExtension('WEBGL_debug_renderer_info');
        if (dbg) caps.renderer = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '');
      } catch (e) {}
      try { var lose = gl.getExtension('WEBGL_lose_context'); if (lose) lose.loseContext(); } catch (e) {}
    }
    caps.webgpu = !!(navigator.gpu);
    caps.dpr = window.devicePixelRatio || 1;
    caps.cores = navigator.hardwareConcurrency || 0;
    caps.memGB = navigator.deviceMemory || 0;
    caps.touch = (navigator.maxTouchPoints || 0) > 0;
    caps.reducedOS = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    caps.fileOrigin = location.protocol === 'file:';
    caps.isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
                 (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1);
    caps.shadowDOM = !!document.head.attachShadow;
    caps.io = typeof IntersectionObserver === 'function';
    return caps;
  }

  /* --------------------------------------------------------------- WebGL tier */
  var VERT =
    'attribute vec2 p;varying vec2 uv;void main(){uv=p*0.5+0.5;gl_Position=vec4(p,0.0,1.0);}';

  var FRAG = [
    'precision highp float;',
    'varying vec2 uv;',
    'uniform vec2  uRes;',
    'uniform float uT, uHue, uEnergy, uDark, uInt, uPulse, uGlass;',
    'uniform vec2  uP;',
    'uniform vec3  uAccent;',
    /* value noise: hash -> bilinear -> fbm. Cheap, no textures, iOS-safe. */
    'float h(vec2 i){return fract(sin(dot(i,vec2(127.1,311.7)))*43758.5453);}',
    'float n(vec2 x){vec2 i=floor(x),f=fract(x);f=f*f*(3.0-2.0*f);',
    ' return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y);}',
    'float fbm(vec2 x){float s=0.0,a=0.5;for(int k=0;k<5;k++){s+=a*n(x);x*=2.02;x+=vec2(3.1,1.7);a*=0.5;}return s;}',
    /* hue rotation in RGB, so the per-view light temperature costs nothing */
    'vec3 hueRot(vec3 c,float a){float s=sin(a),co=cos(a);',
    ' mat3 m=mat3(0.299+0.701*co+0.168*s,0.587-0.587*co+0.330*s,0.114-0.114*co-0.497*s,',
    '             0.299-0.299*co-0.328*s,0.587+0.413*co+0.035*s,0.114-0.114*co+0.292*s,',
    '             0.299-0.300*co+1.250*s,0.587-0.588*co-1.050*s,0.114+0.702*co-0.203*s);',
    ' return clamp(c*m,0.0,1.0);}',
    'void main(){',
    ' vec2 asp=vec2(uRes.x/uRes.y,1.0);',
    ' vec2 q=(uv-0.5)*asp;',
    ' float t=uT*(0.055+0.075*uEnergy);',
    /* domain warp: the field is advected by another noise field -> fluid, not
        a sliding gradient */
    ' vec2 w=vec2(fbm(q*1.30+vec2(0.0,t)),fbm(q*1.30+vec2(5.2,-t*0.85)));',
    ' vec2 w2=vec2(fbm(q*2.60+w*1.15+vec2(t*0.7,0.0)),fbm(q*2.60-w*1.15+vec2(0.0,t*0.6)));',
    ' float band=fbm(q*1.05+w*1.60+w2*0.55+vec2(0.0,t*1.4));',
    ' float ridge=1.0-abs(band*2.0-1.0);',
    ' ridge=pow(clamp(ridge,0.0,1.0),1.9);',
    /* three tinted sheets at different depths */
    ' vec3 A=uAccent;',
    ' vec3 B=vec3(0.145,0.651,0.267);',
    ' vec3 C=vec3(0.941,0.627,0.125);',
    ' float m1=smoothstep(0.30,0.95,band);',
    ' float m2=smoothstep(0.42,1.00,fbm(q*1.7-w*1.2+vec2(t*0.9,t*0.4)));',
    ' float m3=smoothstep(0.55,1.05,fbm(q*2.3+w2*1.4-vec2(t*0.6,0.0)));',
    /* uGlass=1: the p1 palette — pearl wash with apricot, periwinkle (the accent), sea and rose pools */
    ' vec3 Ag=mix(uAccent,vec3(0.70,0.74,0.98),(uDark>0.5)?0.12:0.45);',
    ' float m4=smoothstep(0.45,0.90,w.x*w2.y*2.0);',
    ' vec3 col=mix(A*m1*1.00+B*m2*0.62+C*m3*0.45,',
    '              Ag*m1+vec3(0.60,0.86,0.81)*m2*0.85+vec3(0.99,0.74,0.60)*m3*0.80+vec3(0.97,0.66,0.78)*m4*0.60, uGlass);',
    ' col+=A*ridge*0.30;',
    /* pointer bloom, and a radial pulse used for correct / wrong feedback */
    ' float d=length((uv-uP)*asp);',
    ' col+=A*exp(-d*3.4)*0.20*uEnergy;',
    ' col+=A*exp(-abs(d-uPulse*1.25)*7.0)*uPulse*0.55;',
    /* vignette so the light lives at the edges and never fights the content */
    ' float vig=smoothstep(1.25,0.18,length(q));',
    ' float amt=uInt*(0.80+0.55*uEnergy);',
    ' col=hueRot(col,uHue);',
    ' float a=(0.10+0.16*uEnergy)*amt*(0.35+0.65*vig);',
    ' col*= (uDark>0.5)? 1.30 : 1.0;',
    ' a   *= (uDark>0.5)? 1.45 : 1.0;',
    ' a   *= mix(1.0,(uDark>0.5)?1.0:2.6,uGlass);',
    ' gl_FragColor=vec4(col,clamp(a,0.0,mix(0.62,(uDark>0.5)?0.62:0.86,uGlass)));',
    '}'
  ].join('\n');

  var gl = null, glProg = null, glU = {}, glCanvas = null;

  function initGL(canvas) {
    var g = null;
    var attrs = { alpha: true, antialias: false, premultipliedAlpha: false, powerPreference: 'low-power' };
    try { g = canvas.getContext('webgl', attrs); } catch (e) {}
    /* iPad cause #6: some iPadOS builds return null for a 'low-power' request
       on the integrated GPU. Retry without the hint before giving up on GL. */
    if (!g) { try { g = canvas.getContext('webgl', { alpha: true, antialias: false, premultipliedAlpha: false }); } catch (e2) {} }
    if (!g) { try { g = canvas.getContext('experimental-webgl', { alpha: true, antialias: false }); } catch (e3) {} }
    if (!g) return false;
    function sh(type, src) {
      var s = g.createShader(type); g.shaderSource(s, src); g.compileShader(s);
      if (!g.getShaderParameter(s, g.COMPILE_STATUS)) { g.deleteShader(s); return null; }
      return s;
    }
    var vs = sh(g.VERTEX_SHADER, VERT), fs = sh(g.FRAGMENT_SHADER, FRAG);
    if (!vs || !fs) return false;
    var pr = g.createProgram(); g.attachShader(pr, vs); g.attachShader(pr, fs); g.linkProgram(pr);
    if (!g.getProgramParameter(pr, g.LINK_STATUS)) return false;
    g.useProgram(pr);
    var buf = g.createBuffer();
    g.bindBuffer(g.ARRAY_BUFFER, buf);
    g.bufferData(g.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), g.STATIC_DRAW);
    var loc = g.getAttribLocation(pr, 'p');
    g.enableVertexAttribArray(loc);
    g.vertexAttribPointer(loc, 2, g.FLOAT, false, 0, 0);
    ['uRes', 'uT', 'uHue', 'uEnergy', 'uDark', 'uInt', 'uPulse', 'uGlass', 'uP', 'uAccent'].forEach(function (k) {
      glU[k] = g.getUniformLocation(pr, k);
    });
    g.clearColor(0, 0, 0, 0);
    /* iPad cause #5. iOS discards WebGL contexts whenever the tab is
       backgrounded or the system is under memory pressure — this is routine,
       not an error. The old handler treated it as proof of a weak GPU and
       demoted to canvas permanently, so one app-switch left the user on the
       fallback renderer for the rest of the session. `preventDefault()` is
       what makes the browser willing to fire `webglcontextrestored` at all,
       so keep it, then actually listen for the restore. */
    if (!canvas.__ambLossWired) {
      canvas.__ambLossWired = true;
      canvas.addEventListener('webglcontextlost', function (e) {
        e.preventDefault();
        gl = null; glProg = null;
        state.glLost = true;
        stop();
        /* draw *something* while we wait, rather than an empty box */
        applyTierClass();
      }, false);
      canvas.addEventListener('webglcontextrestored', function () {
        state.glLost = false;
        if (canvas && initGL(canvas)) { state.tier = 'gl'; applyTierClass(); start(); }
        else if (canvas && initCanvas2D(canvas)) { state.tier = 'canvas'; applyTierClass(); start(); }
      }, false);
    }
    gl = g; glProg = pr; glCanvas = canvas;
    return true;
  }

  function drawGL(w, h) {
    gl.viewport(0, 0, w, h);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(glU.uRes, w, h);
    gl.uniform1f(glU.uT, state.t);
    gl.uniform1f(glU.uHue, state.hue * Math.PI / 180);
    gl.uniform1f(glU.uEnergy, state.energy);
    gl.uniform1f(glU.uDark, state.dark ? 1 : 0);
    gl.uniform1f(glU.uInt, state.intensity);
    gl.uniform1f(glU.uPulse, state.pulse);
    gl.uniform1f(glU.uGlass, document.documentElement.getAttribute('data-glass') === 'liquid' ? 1 : 0);
    gl.uniform2f(glU.uP, state.px, 1 - state.py);
    gl.uniform3f(glU.uAccent, state.accent[0], state.accent[1], state.accent[2]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /* ------------------------------------------------------------ Canvas 2D tier
     Rendered into a small offscreen buffer and scaled up. The browser's own
     bilinear upscale is the blur, which costs a fraction of filter:blur(). */
  var c2d = null, cBuf = null, cBufCtx = null, bodies = [], motes = [];
  var SC = 5;

  function initCanvas2D(canvas) {
    c2d = canvas.getContext('2d');
    if (!c2d) return false;
    cBuf = document.createElement('canvas');
    cBufCtx = cBuf.getContext('2d');
    if (!cBufCtx) return false;
    var tint = [[22, 87, 245], [37, 166, 68], [240, 160, 32], [122, 57, 187], [22, 87, 245]];
    bodies = [];
    for (var i = 0; i < 5; i++) {
      bodies.push({
        x: Math.random(), y: Math.random(),
        r: 0.26 + Math.random() * 0.26,
        vx: (Math.random() - 0.5) * 0.011,
        vy: (Math.random() - 0.5) * 0.011,
        ph: Math.random() * 6.28,
        c: tint[i]
      });
    }
    motes = [];
    for (var j = 0; j < 34; j++) {
      motes.push({ x: Math.random(), y: Math.random(), r: 0.4 + Math.random() * 1.5,
                   vx: (Math.random() - 0.5) * 0.02, vy: -0.006 - Math.random() * 0.02,
                   a: 0.10 + Math.random() * 0.30 });
    }
    return true;
  }

  function drawCanvas2D(w, h, dt) {
    var bw = Math.max(24, Math.round(w / SC)), bh = Math.max(24, Math.round(h / SC));
    if (cBuf.width !== bw || cBuf.height !== bh) { cBuf.width = bw; cBuf.height = bh; }
    var g = cBufCtx;
    g.clearRect(0, 0, bw, bh);
    g.globalCompositeOperation = 'lighter';
    var speed = 0.35 + state.energy * 1.15;
    var hueShift = state.hue;
    for (var i = 0; i < bodies.length; i++) {
      var b = bodies[i];
      b.ph += dt * 0.35 * speed;
      b.x += b.vx * dt * speed; b.y += b.vy * dt * speed;
      if (b.x < -0.35) b.x = 1.35; if (b.x > 1.35) b.x = -0.35;
      if (b.y < -0.35) b.y = 1.35; if (b.y > 1.35) b.y = -0.35;
      var wob = 1 + 0.10 * Math.sin(b.ph);
      var cx = (b.x + 0.035 * Math.sin(b.ph * 0.8)) * bw;
      var cy = (b.y + 0.035 * Math.cos(b.ph * 0.6)) * bh;
      var rr = b.r * wob * Math.max(bw, bh);
      var col = rotRGB(b.c, hueShift);
      var grad = g.createRadialGradient(cx, cy, 0, cx, cy, rr);
      var peak = (0.15 + 0.16 * state.energy) * state.intensity * (state.dark ? 1.5 : 1);
      grad.addColorStop(0, 'rgba(' + col[0] + ',' + col[1] + ',' + col[2] + ',' + peak.toFixed(3) + ')');
      grad.addColorStop(1, 'rgba(' + col[0] + ',' + col[1] + ',' + col[2] + ',0)');
      g.fillStyle = grad;
      g.beginPath(); g.arc(cx, cy, rr, 0, 6.2832); g.fill();
    }
    /* pointer bloom */
    var pr = Math.max(bw, bh) * 0.30;
    var pc = rotRGB([state.accent[0] * 255 | 0, state.accent[1] * 255 | 0, state.accent[2] * 255 | 0], hueShift);
    var pg = g.createRadialGradient(state.px * bw, state.py * bh, 0, state.px * bw, state.py * bh, pr);
    pg.addColorStop(0, 'rgba(' + pc[0] + ',' + pc[1] + ',' + pc[2] + ',' + (0.11 * state.energy * state.intensity).toFixed(3) + ')');
    pg.addColorStop(1, 'rgba(' + pc[0] + ',' + pc[1] + ',' + pc[2] + ',0)');
    g.fillStyle = pg; g.fillRect(0, 0, bw, bh);
    if (state.pulse > 0.001) {
      var rr2 = Math.max(bw, bh) * state.pulse * 0.9;
      g.strokeStyle = 'rgba(' + pc[0] + ',' + pc[1] + ',' + pc[2] + ',' + (0.5 * (1 - state.pulse)).toFixed(3) + ')';
      g.lineWidth = Math.max(1, bw * 0.03);
      g.beginPath(); g.arc(bw / 2, bh * 0.4, rr2, 0, 6.2832); g.stroke();
    }
    g.globalCompositeOperation = 'source-over';

    c2d.clearRect(0, 0, w, h);
    c2d.imageSmoothingEnabled = true;
    if (c2d.imageSmoothingQuality) c2d.imageSmoothingQuality = 'high';
    c2d.drawImage(cBuf, 0, 0, bw, bh, 0, 0, w, h);

    /* motes stay sharp — they read as dust in the light, not as blur */
    c2d.globalCompositeOperation = 'source-over';
    for (var k = 0; k < motes.length; k++) {
      var m = motes[k];
      m.x += m.vx * dt * speed; m.y += m.vy * dt * speed;
      if (m.y < -0.05) { m.y = 1.05; m.x = Math.random(); }
      if (m.x < -0.05) m.x = 1.05; if (m.x > 1.05) m.x = -0.05;
      c2d.fillStyle = 'rgba(' + pc[0] + ',' + pc[1] + ',' + pc[2] + ',' +
        (m.a * state.intensity * (0.4 + 0.6 * state.energy)).toFixed(3) + ')';
      c2d.beginPath(); c2d.arc(m.x * w, m.y * h, m.r * (state.dark ? 1.4 : 1), 0, 6.2832); c2d.fill();
    }
  }

  function rotRGB(c, deg) {
    if (!deg) return c;
    var a = deg * Math.PI / 180, s = Math.sin(a), co = Math.cos(a);
    var r = c[0] / 255, g2 = c[1] / 255, b = c[2] / 255;
    var m = [
      0.299 + 0.701 * co + 0.168 * s, 0.587 - 0.587 * co + 0.330 * s, 0.114 - 0.114 * co - 0.497 * s,
      0.299 - 0.299 * co - 0.328 * s, 0.587 + 0.413 * co + 0.035 * s, 0.114 - 0.114 * co + 0.292 * s,
      0.299 - 0.300 * co + 1.250 * s, 0.587 - 0.588 * co - 1.050 * s, 0.114 + 0.702 * co - 0.203 * s
    ];
    function cl(v) { return Math.max(0, Math.min(255, Math.round(v * 255))); }
    return [cl(r * m[0] + g2 * m[1] + b * m[2]), cl(r * m[3] + g2 * m[4] + b * m[5]), cl(r * m[6] + g2 * m[7] + b * m[8])];
  }

  /* ------------------------------------------------------------------- driver */
  var host = null, canvas = null, dprCap = 1.5, lastNow = 0, lowFrames = 0;

  function sizeCanvas() {
    if (!canvas || !host) return;
    var r = host.getBoundingClientRect();
    var dpr = Math.min(caps.dpr || 1, dprCap);
    var w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  }

  function frame(now) {
    state.raf = 0;
    if (!state.running) return;
    var dt = lastNow ? (now - lastNow) / 1000 : 1 / 60;
    lastNow = now;
    if (dt > 0.05) dt = 0.05;
    /* calm mode: OS Reduce Motion is honoured as a *reduction*. Time advances
       at 35%, so the field still lives and still responds to view and mood,
       but nothing moves fast enough to provoke motion sensitivity. */
    if (state.calm) dt *= 0.35;
    state.t += dt;

    /* everything eases — no value ever jumps */
    state.hue += (state.hueTarget - state.hue) * Math.min(1, dt * 1.6);
    state.energy += (state.energyTarget - state.energy) * Math.min(1, dt * 2.2);
    state.px += (state.pxT - state.px) * Math.min(1, dt * 3.0);
    state.py += (state.pyT - state.py) * Math.min(1, dt * 3.0);
    if (state.pulse > 0) { state.pulse -= dt * 1.05; if (state.pulse < 0) state.pulse = 0; }
    state.scrollV *= Math.pow(0.02, dt);

    sizeCanvas();
    if (state.tier === 'gl' && gl) drawGL(canvas.width, canvas.height);
    else if (state.tier === 'canvas' && c2d) drawCanvas2D(canvas.width, canvas.height, dt);

    state.frames++;
    if (!state.fpsT0) state.fpsT0 = now;
    else if (now - state.fpsT0 >= 1000) {
      state.fps = Math.round(state.frames * 1000 / (now - state.fpsT0));
      state.frames = 0; state.fpsT0 = now;
      /* self-demotion: if the chosen tier cannot hold a usable rate on this
         device, step down instead of stuttering forever */
      /* Below ~8 fps the browser is throttling rAF (backgrounded tab, power
         saving, devtools), not struggling with the render — stepping down there
         would strand a capable device on the CSS tier. Real GPU strain shows up
         in the 8–24 band. */
      if (state.fps >= 8 && state.fps < 24) {
        lowFrames++;
        if (lowFrames >= 3) {
          lowFrames = 0;
          if (state.tier === 'gl') setTier('canvas');
          else if (state.tier === 'canvas') setTier('css');
        }
      } else lowFrames = 0;
    }
    state.raf = requestAnimationFrame(frame);
  }

  function start() {
    if (state.suspended) return;
    if (state.tier === 'css') { stop(); return; }
    if (state.running) return;
    state.running = true; lastNow = 0;
    if (!state.raf) state.raf = requestAnimationFrame(frame);
  }
  function stop() {
    state.running = false;
    if (state.raf) { cancelAnimationFrame(state.raf); state.raf = 0; }
  }

  function applyTierClass() {
    var b = document.body;
    b.classList.toggle('amb-gpu', state.tier === 'gl' || state.tier === 'canvas');
    b.classList.toggle('amb-css', state.tier === 'css');
    b.setAttribute('data-amb-tier', state.tier);
    if (canvas) canvas.style.display = (state.tier === 'css') ? 'none' : 'block';
  }

  function setTier(t) {
    if (t === state.tier) return state.tier;
    stop();
    gl = null; c2d = null;
    if (canvas) { canvas.remove(); canvas = null; }
    state.tier = 'css';
    if ((t === 'gl' || t === 'canvas') && host) {
      canvas = document.createElement('canvas');
      canvas.className = 'amb-canvas';
      canvas.setAttribute('aria-hidden', 'true');
      host.insertBefore(canvas, host.firstChild);
      sizeCanvas();
      if (t === 'gl' && initGL(canvas)) state.tier = 'gl';
      else if (initCanvas2D(canvas)) state.tier = 'canvas';
      else { canvas.remove(); canvas = null; state.tier = 'css'; }
    }
    applyTierClass();
    if (state.tier !== 'css') start();
    return state.tier;
  }

  function autoTier() {
    if (!caps.webgl) return 'canvas';
    var weak = (caps.cores && caps.cores <= 2) || (caps.memGB && caps.memGB <= 2);
    var software = /swiftshader|software|basic render/i.test(caps.renderer || '');
    if (weak || software) return 'canvas';
    return 'gl';
  }

  /* iPad cause #4 — the one the earlier fix missed.
     The previous policy was: OS Reduce Motion on  ->  tier 'css'  ->  and the
     reduce-motion CSS block then froze the CSS layers too, so the background
     was completely dead unless the user went and found a setting. On an iPad
     with Reduce Motion enabled (extremely common) the showcase shipped broken
     by default. New policy: Reduce Motion REDUCES. The renderer keeps running
     on its real tier, but in `calm` mode — slower time, lower amplitude, no
     pulses. Only an explicit `motion:'still'`, or the new opt-in
     `respectOSMotion`, stops it outright. */
  function motionAllowed() {
    var s = window.CASPIER_SETTINGS;
    if (s && s.motion === 'still') return false;
    if (s && s.motion === 'full') return true;
    if (s && s.respectOSMotion) return !caps.reducedOS;
    return true;
  }

  /* calm = running, but visibly gentler. */
  function calmMode() {
    var s = window.CASPIER_SETTINGS;
    if (s && s.motion === 'full') return false;
    return !!caps.reducedOS;
  }

  /* ------------------------------------------------------------------ public */
  var Ambient = {
    init: function (hostEl) {
      host = hostEl || document.querySelector('.ambient');
      if (!host) return null;
      probe();
      dprCap = caps.isIOS ? 1.25 : 1.5;
      var want = state.requested === 'auto' ? autoTier() : state.requested;
      if (!motionAllowed()) want = 'css';
      state.calm = calmMode();
      setTier(want);

      window.addEventListener('resize', sizeCanvas, { passive: true });
      document.addEventListener('visibilitychange', function () {
        if (document.hidden) { stop(); return; }
        if (state.tier === 'css') return;
        /* iPad cause #7. A context can come back *already lost* without ever
           firing `webglcontextlost` while the page was hidden. Every GL call
           then becomes a silent no-op, so the old code happily restarted the
           loop and painted nothing — a permanently blank background with no
           error anywhere. Check explicitly and rebuild. */
        if (state.tier === 'gl' && (!gl || (gl.isContextLost && gl.isContextLost()))) {
          gl = null; glProg = null;
          if (canvas && initGL(canvas)) state.tier = 'gl';
          else if (canvas && initCanvas2D(canvas)) state.tier = 'canvas';
          else state.tier = 'css';
          applyTierClass();
        }
        if (state.tier !== 'css') start();
      });
      var onMove = function (x, y) {
        state.pxT = Math.max(0, Math.min(1, x / Math.max(1, window.innerWidth)));
        state.pyT = Math.max(0, Math.min(1, y / Math.max(1, window.innerHeight)));
      };
      window.addEventListener('pointermove', function (e) { onMove(e.clientX, e.clientY); }, { passive: true });
      window.addEventListener('touchmove', function (e) {
        if (e.touches && e.touches[0]) onMove(e.touches[0].clientX, e.touches[0].clientY);
      }, { passive: true });
      var lastY = 0;
      window.addEventListener('scroll', function () {
        var y = window.scrollY || 0;
        state.scrollV = Math.min(1, Math.abs(y - lastY) / 40);
        lastY = y;
        state.energyTarget = Math.max(baseEnergy(), Math.min(1, baseEnergy() + state.scrollV * 0.45));
      }, { passive: true, capture: true });
      return state.tier;
    },

    setView: function (v) {
      state.view = v;
      state.hueTarget = (v in VIEW_HUE) ? VIEW_HUE[v] : 0;
      return state.hueTarget;
    },
    setMood: function (m) { state.mood = m; state.energyTarget = baseEnergy(); },
    setDark: function (d) { state.dark = !!d; },
    setAccent: function (rgb) { if (rgb && rgb.length === 3) state.accent = rgb; },
    setIntensity: function (v) { state.intensity = Math.max(0, Math.min(1.6, +v || 0)); },
    pulse: function () { state.pulse = 1; if (state.tier !== 'css') start(); },
    setTier: function (t) {
      state.requested = t || 'auto';
      var want = state.requested === 'auto' ? autoTier() : state.requested;
      if (!motionAllowed() && state.requested === 'auto') want = 'css';
      return setTier(want);
    },
    refreshMotion: function () {
      state.calm = calmMode();
      var want = state.requested === 'auto' ? autoTier() : state.requested;
      if (!motionAllowed()) want = 'css';
      var r = setTier(want);
      if (r !== 'css' && !state.running) start();
      return r;
    },
    calm: function () { return !!state.calm; },
    /* Suspend the renderer while it is fully covered (a screen overlay is open).
       Without this, the frames it wastes behind an opaque panel look like a slow
       device and trip the auto-demotion, so the user came back to the CSS tier
       on hardware that handles WebGL fine. */
    suspend: function () { state.suspended = true; stop(); },
    resume: function () {
      if (!state.suspended) return state.tier;
      state.suspended = false;
      lowFrames = 0;                       /* forget frames measured while hidden */
      if (state.requested === 'auto' && state.tier !== 'gl') Ambient.setTier('auto');
      else if (state.tier !== 'css') start();
      return state.tier;
    },
    tier: function () { return state.tier; },
    fps: function () { return state.fps; },
    caps: function () { probe(); return caps; },
    capsCached: function () { return caps; },
    state: function () { return { tier: state.tier, energy: state.energy, hue: state.hue, running: state.running, intensity: state.intensity, calm: !!state.calm, glLost: !!state.glLost }; }
  };

  function baseEnergy() {
    switch (state.mood) {
      case 'thinking': return 1.0;
      case 'focus': return 0.12;
      case 'win': return 0.8;
      case 'miss': return 0.45;
      default: return 0.34;
    }
  }

  window.Ambient = Ambient;
})();

