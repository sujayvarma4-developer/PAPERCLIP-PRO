// The glowing neuron background. Same scene as neural-sim/neural_sim.py, drawn with the graphics card.
// window.Scene = { fire(name), burst(), click(x, y), onSelect, ... } is used by ui.js.
{
  const glc = document.getElementById('gl'), ovc = document.getElementById('over');
  const ctx = ovc.getContext('2d');
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const TONES = [[255, 105, 20], [255, 140, 30], [255, 175, 50], [255, 205, 85], [230, 70, 25]];
  const GOLD = [255, 205, 120], ORANGE = [255, 140, 30], HOT = [255, 240, 205];
  const ACTS = { ReLU: 0.55, Sigmoid: 0.8, Tanh: 0.7, GELU: 0.6, SoftMax: 0.5 };
  const HOME = [0.22, -0.10, 1250];   // turn, tilt, distance
  const SWAY = 0.3, DEEP = 0.55;      // how far it sways by itself, how deep the network is
  const GAIN = 0.36, MAX_SIGNALS = 900;
  const mix = (a, b, t) => { t = Math.max(0, Math.min(1, t)); return a.map((v, i) => v + (b[i] - v) * t); };
  const css = (c) => `rgb(${c.map(Math.round).join(',')})`;

  // Fixed random numbers, so the network has the same shape every time.
  let seed = 7;
  const rnd = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const uni = (a, b) => a + rnd() * (b - a);

  const neuron = (layer, i, pos, name) => ({ layer, i, pos, name, label: '', charge: 0, flash: 0, cool: 0, fired: 0, out: [], sx: 0, sy: 0, scale: 1, vis: true });
  const side = (layer, x, c) => Array.from({ length: 26 }, (_, i) => neuron(layer, i, [x + uni(-140, 140), (i - 12.5) * 34 + uni(-12, 12), uni(-460, 460)], c + (i + 1)));
  const left = side(0, -720, 'A');
  const mid = Array.from({ length: 25 }, (_, i) => neuron(1, i, [0, (i - 12) * 27, 0], 'H' + (i + 1)));
  const right = side(2, 720, 'B');
  const all = [...left, ...mid, ...right], edges = [];
  for (const [src, dst] of [[left, mid], [mid, right]]) for (const a of src) for (const b of dst) {
    const e = { a, b, w: uni(-1, 1), heat: 0, tone: TONES[Math.floor(rnd() * 5)] };
    a.out.push(e); edges.push(e);
  }

  let [yaw, pitch, dist] = HOME, sway = !still, spin = 0, paused = false, speed = 1, names = true;
  // look = how bright, how visible the names are, and how far the middle moves left. It glides to `goal`.
  let mode = 'idle', look = { dim: 0.8, names: 1, shift: 0, wide: 0.6 }, goal = { ...look };
  let home = [...HOME], cover = null; // cover = the start box, so names are not drawn under it
  const specks = Array.from({ length: 46 }, () => ({ x: rnd(), y: rnd(), r: 0.6 + rnd() * 1.5, v: 0.4 + rnd(), p: rnd() * 6.3 }));
  let signals = [], selected = null, inputTimer = 0, last = 0, W = 1, H = 1, D = 1;
  const acts = ['ReLU', 'SoftMax'];

  const threshold = (n) => ACTS[acts[n.layer === 1 ? 0 : 1]];
  function fire(n, strong) {
    n.flash = 1; n.charge = 0; n.cool = 0.25; n.fired++;
    for (const e of n.out) if ((strong || e.w > 0) && signals.length < MAX_SIGNALS && Math.random() < (strong ? 0.8 : 0.45 * e.w)) signals.push([e, 0, 0.7 + Math.random() * 0.6]);
  }

  function step(dt) {
    const s = dt * speed;
    if (sway) spin += dt;
    inputTimer -= s;
    while (inputTimer <= 0) { fire(left[Math.floor(Math.random() * 26)]); inputTimer += still ? 0.6 : 0.12; }
    const keep = [], arrived = [];
    for (const g of signals) { g[1] += g[2] * s; (g[1] >= 1 ? arrived : keep).push(g); }
    signals = keep;
    for (const [e] of arrived) {
      e.heat = 1; const b = e.b; b.charge += e.w; b.flash = Math.max(b.flash, 0.35);
      if (b.charge >= threshold(b) && b.cool <= 0) fire(b);
    }
    for (const g of signals) g[0].heat = Math.max(g[0].heat, 0.5);
    const f3 = Math.exp(-3 * s), f1 = Math.exp(-1.5 * s);
    for (const n of all) { n.flash *= f3; n.charge *= f1; n.cool -= s; }
    for (const e of edges) e.heat *= f3;
  }

  // Find the closest view where every neuron stays on screen, also while the network sways.
  function fit(shift) {
    const halfW = (W - shift) / 2 - 22, top = H / 2 - 4, f = H * 1.35;
    const fits = (d, k) => [-SWAY, -SWAY / 2, 0, SWAY / 2, SWAY].every((s) => {
      const cY = Math.cos(HOME[0] + s), sY = Math.sin(HOME[0] + s), cP = Math.cos(HOME[1]), sP = Math.sin(HOME[1]);
      return all.every((n) => {
        const x0 = n.pos[0] * k, z0 = n.pos[2] * DEEP, x = x0 * cY - z0 * sY, z1 = x0 * sY + z0 * cY;
        const y = n.pos[1] * (n.layer === 1 ? 1 : 0.9) * cP - z1 * sP, zz = n.pos[1] * sP + z1 * cP + d;
        return zz > 200 && Math.abs(x * f / zz) < halfW && Math.abs(y * f / zz) < top - 14;
      });
    });
    // Of all the views that fit, take the one that fills the screen best (big and wide).
    let best = null, score = 0;
    for (let d = 1150; d <= 6000; d = Math.round(d * 1.04)) for (let k = 2.2; k >= 0.4; k -= 0.05) {
      if (k / d / d <= score) break;
      if (fits(d, k)) { best = [d, k]; score = k / d / d; break; }
    }
    return best || [6000, 0.4];
  }

  function project() {
    const ry = yaw + (sway ? SWAY * Math.sin(spin * 0.3) : 0), cx = (W - look.shift) / 2, cy = H / 2 + 8, f = H * 1.35;
    const cY = Math.cos(ry), sY = Math.sin(ry), cP = Math.cos(pitch), sP = Math.sin(pitch);
    for (const n of all) {
      let x = n.pos[0] * look.wide, y = n.pos[1] * (n.layer === 1 ? 1 : 0.9), z = n.pos[2] * DEEP;
      [x, z] = [x * cY - z * sY, x * sY + z * cY];
      [y, z] = [y * cP - z * sP, y * sP + z * cP];
      const zz = z + dist; n.vis = zz >= 80; n.scale = f / Math.max(80, zz);
      n.sx = cx + x * n.scale; n.sy = cy + y * n.scale;
    }
    return f / dist;
  }

  // ---------- WebGL: lines and lights are added together, then blurred for the glow ----------
  const gl = glc.getContext('webgl', { antialias: false, alpha: false, powerPreference: 'low-power' });
  let G = null;
  function setupGL() {
    const prog = (vs, fs) => {
      const p = gl.createProgram();
      for (const [t, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, 'precision mediump float;' + fs]]) {
        const s = gl.createShader(t); gl.shaderSource(s, src); gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
        gl.attachShader(p, s);
      }
      gl.linkProgram(p);
      const o = { p, u: {}, a: {} };
      for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) { const n = gl.getActiveUniform(p, i).name; o.u[n] = gl.getUniformLocation(p, n); }
      for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_ATTRIBUTES); i++) { const n = gl.getActiveAttrib(p, i).name; o.a[n] = gl.getAttribLocation(p, n); }
      return o;
    };
    const quad = 'attribute vec2 q;varying vec2 v;void main(){v=q*.5+.5;gl_Position=vec4(q,0.,1.);}';
    G = {
      line: prog('attribute vec2 pos;attribute vec2 off;attribute vec3 col;uniform vec2 res;varying vec2 o;varying vec3 c;void main(){o=off;c=col;vec2 p=pos/res*2.-1.;gl_Position=vec4(p.x,-p.y,0.,1.);}',
        'varying vec2 o;varying vec3 c;void main(){float a=clamp(o.y-abs(o.x)+.5,0.,1.);gl_FragColor=vec4(c*a,1.);}'),
      dot: prog('attribute vec2 pos;attribute float size;attribute vec3 col;uniform vec2 res;varying vec3 c;void main(){c=col;vec2 p=pos/res*2.-1.;gl_Position=vec4(p.x,-p.y,0.,1.);gl_PointSize=size;}',
        'varying vec3 c;void main(){float k=max(0.,1.-length(gl_PointCoord*2.-1.));gl_FragColor=vec4(c*k*k,1.);}'),
      blur: prog(quad, 'varying vec2 v;uniform sampler2D t;uniform vec2 d;void main(){vec3 s=texture2D(t,v).rgb*.227;s+=(texture2D(t,v+d*1.385).rgb+texture2D(t,v-d*1.385).rgb)*.316;s+=(texture2D(t,v+d*3.231).rgb+texture2D(t,v-d*3.231).rgb)*.0703;gl_FragColor=vec4(s,1.);}'),
      down: prog(quad, 'varying vec2 v;uniform sampler2D t;uniform vec2 d;void main(){vec3 s=vec3(0.);for(int i=0;i<4;i++)for(int j=0;j<4;j++)s+=texture2D(t,v+d*(vec2(float(i),float(j))-1.5)).rgb;gl_FragColor=vec4(s/16.,1.);}'),
      show: prog(quad, 'varying vec2 v;uniform sampler2D t;uniform sampler2D b;uniform float asp;uniform float dim;float g(vec2 c,float r){vec2 p=(v-c)*vec2(asp,1.);float k=max(0.,1.-length(p)/r);return k*k;}float h(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);}void main(){vec3 c=mix(vec3(.04,.051,.066),vec3(.055,.071,.09),v.y);c+=vec3(.03,.055,.07)*(g(vec2(.5),.6)+g(vec2(.1,.2),.5)+g(vec2(.9,.8),.5));c+=(h(v*913.)-.5)*.006;c+=(texture2D(t,v).rgb+texture2D(b,v).rgb*1.5)*dim;gl_FragColor=vec4(c,1.);}'),
      quad: gl.createBuffer(), lineBuf: gl.createBuffer(), dotBuf: gl.createBuffer(),
      lines: new Float32Array(edges.length * 6 * 7), dots: new Float32Array((MAX_SIGNALS + 200) * 6),
    };
    gl.bindBuffer(gl.ARRAY_BUFFER, G.quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    targets();
  }
  function target(w, h) {
    const tex = gl.createTexture(), fb = gl.createFramebuffer();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { tex, fb, w, h };
  }
  function targets() {
    for (const k of ['acc', 's1', 's2']) if (G[k]) { gl.deleteTexture(G[k].tex); gl.deleteFramebuffer(G[k].fb); }
    const w = glc.width, h = glc.height, k = 6 * D;
    G.acc = target(w, h);
    G.s1 = target(Math.max(1, Math.round(w / k)), Math.max(1, Math.round(h / k)));
    G.s2 = target(G.s1.w, G.s1.h);
  }
  function pass(p, to, tex, d, extra) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, to ? to.fb : null);
    gl.viewport(0, 0, to ? to.w : glc.width, to ? to.h : glc.height);
    gl.useProgram(p.p);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex); gl.uniform1i(p.u.t, 0);
    if (d) gl.uniform2f(p.u.d, d[0], d[1]);
    if (extra) { gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, extra); gl.uniform1i(p.u.b, 1); gl.uniform1f(p.u.asp, W / H); gl.uniform1f(p.u.dim, look.dim); }
    gl.bindBuffer(gl.ARRAY_BUFFER, G.quad);
    gl.enableVertexAttribArray(p.a.q); gl.vertexAttribPointer(p.a.q, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.disableVertexAttribArray(p.a.q);
  }
  function drawBuffer(p, buf, data, count, mode, attrs, stride) {
    gl.useProgram(p.p); gl.uniform2f(p.u.res, glc.width, glc.height);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, count * stride), gl.DYNAMIC_DRAW);
    let o = 0;
    for (const [n, size] of attrs) { gl.enableVertexAttribArray(p.a[n]); gl.vertexAttribPointer(p.a[n], size, gl.FLOAT, false, stride * 4, o * 4); o += size; }
    gl.drawArrays(mode, 0, count);
    for (const [n] of attrs) gl.disableVertexAttribArray(p.a[n]);
  }
  function drawGL(dref) {
    const L = G.lines; let v = 0;
    for (const e of edges) {
      const { a, b } = e; if (!a.vis || !b.vis) continue;
      const depth = (a.scale + b.scale) * 0.5 / dref;
      let k = GAIN * (0.35 + 0.65 * Math.abs(e.w)) * Math.min(1.4, Math.max(0.35, depth)); if (e.w < 0) k *= 0.5;
      const h = e.heat > 0.02 ? e.heat * 0.75 : 0, half = (0.5 + (e.heat > 0.85 ? 0.4 : 0)) * D;
      const r = (e.tone[0] * k * (1 - h) + GOLD[0] * h) / 255, g = (e.tone[1] * k * (1 - h) + GOLD[1] * h) / 255, bl = (e.tone[2] * k * (1 - h) + GOLD[2] * h) / 255;
      const x1 = a.sx * D, y1 = a.sy * D, x2 = b.sx * D, y2 = b.sy * D, len = Math.hypot(x2 - x1, y2 - y1) || 1, o = half + 0.5;
      const nx = -(y2 - y1) / len * o, ny = (x2 - x1) / len * o;
      for (const [x, y, s] of [[x1, y1, 1], [x1, y1, -1], [x2, y2, 1], [x2, y2, 1], [x1, y1, -1], [x2, y2, -1]]) {
        L[v++] = x + nx * s; L[v++] = y + ny * s; L[v++] = s * o; L[v++] = half; L[v++] = r; L[v++] = g; L[v++] = bl;
      }
    }
    const P = G.dots; let d = 0;
    const dot = (x, y, r, c) => { P[d++] = x * D; P[d++] = y * D; P[d++] = r * 2 * D; P[d++] = c[0] / 255; P[d++] = c[1] / 255; P[d++] = c[2] / 255; };
    for (const [e, t] of signals) if (e.a.vis && e.b.vis) dot(e.a.sx + (e.b.sx - e.a.sx) * t, e.a.sy + (e.b.sy - e.a.sy) * t, 8, [255, 215, 140]);
    for (const n of all) if (n.vis) { if (n.layer !== 1) dot(n.sx, n.sy, 7, [150, 70, 10]); if (n.flash > 0.2) dot(n.sx, n.sy, 30, [255 * n.flash + 40, 125 * n.flash + 20, 28]); }
    gl.bindFramebuffer(gl.FRAMEBUFFER, G.acc.fb); gl.viewport(0, 0, glc.width, glc.height);
    gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
    drawBuffer(G.line, G.lineBuf, L, v / 7, gl.TRIANGLES, [['pos', 2], ['off', 2], ['col', 3]], 7);
    drawBuffer(G.dot, G.dotBuf, P, d / 6, gl.POINTS, [['pos', 2], ['size', 1], ['col', 3]], 6);
    gl.disable(gl.BLEND);
    const s = G.s1;
    pass(G.down, s, G.acc.tex, [1 / (s.w * 4), 1 / (s.h * 4)]);
    for (let i = 0; i < 2; i++) { pass(G.blur, G.s2, s.tex, [(1 + i) / s.w, 0]); pass(G.blur, s, G.s2.tex, [0, (1 + i) / s.h]); }
    pass(G.show, null, G.acc.tex, null, s.tex);
  }

  // ---------- sharp details on top ----------
  function outlined(t, x, y, color, align) {
    ctx.textAlign = align; ctx.lineWidth = 3.5; ctx.strokeStyle = 'rgba(10,13,17,.94)'; ctx.strokeText(t, x, y); ctx.fillStyle = color; ctx.fillText(t, x, y);
  }
  function drawOver(dref) {
    ctx.setTransform(D, 0, 0, D, 0, 0); ctx.clearRect(0, 0, W, H); ctx.lineJoin = 'round'; ctx.textBaseline = 'middle';
    const zoom = HOME[2] / dist;
    const t0 = still ? 0 : performance.now() / 1000;
    ctx.fillStyle = '#fbfaf2';
    for (const p of specks) { ctx.globalAlpha = 0.35 + 0.35 * Math.sin(t0 * p.v + p.p); ctx.beginPath(); ctx.arc(((p.x + t0 * 0.002 * p.v) % 1) * W, ((p.y + 1 - (t0 * 0.004 * p.v) % 1) % 1) * H, p.r, 0, 7); ctx.fill(); }
    ctx.globalAlpha = Math.min(1, look.dim * 1.2); ctx.fillStyle = '#fff5d7';
    for (const [e, t] of signals) if (e.a.vis && e.b.vis) ctx.fillRect(e.a.sx + (e.b.sx - e.a.sx) * t - 1, e.a.sy + (e.b.sy - e.a.sy) * t - 1, 2, 2);
    for (const n of all) if (n.vis && n.layer !== 1) {
      ctx.beginPath(); ctx.arc(n.sx, n.sy, Math.max(2, 3 * Math.min(3, n.scale / dref) * Math.min(1.6, zoom) + n.flash * 4), 0, 7); ctx.fillStyle = css(mix(ORANGE, HOT, n.flash)); ctx.fill();
    }
    const head = mid[0];
    ctx.globalAlpha = look.names;
    const fs = Math.max(11, Math.min(17, 12.5 * zoom * Math.max(0.9, H / 860)));
    ctx.font = `500 ${fs}px Geist, "Segoe UI", sans-serif`;
    const gap = Math.abs(mid[13].sy - mid[12].sy), every = gap * 1.0 >= fs * 0.95 ? 1 : gap * 2 >= fs ? 2 : 3;
    for (const n of mid) {
      if (!n.vis) continue;
      const under = cover && n.sy > cover[0] && n.sy < cover[1];
      ctx.globalAlpha = look.names * (under ? 0.18 : 1);
      const rel = Math.max(0.6, Math.min(2.5, n.scale / dref * zoom)) * Math.max(1, H / 860), s = 8 * rel * (1 + 0.35 * n.flash);
      ctx.beginPath(); ctx.moveTo(n.sx, n.sy - s); ctx.lineTo(n.sx - s * 0.9, n.sy + s * 0.7); ctx.lineTo(n.sx + s * 0.9, n.sy + s * 0.7); ctx.closePath();
      ctx.fillStyle = css(mix([12, 18, 32], [255, 150, 40], n.flash * 0.8)); ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = css(mix([255, 120, 30], HOT, n.flash)); ctx.stroke();
      if (n.flash > 0.1) { ctx.beginPath(); ctx.arc(n.sx, n.sy, s * (1.3 + (1 - n.flash) * 2.2), 0, 7); ctx.lineWidth = 1; ctx.strokeStyle = css(mix([90, 40, 5], [255, 170, 70], n.flash)); ctx.stroke(); }
      if (under || (n.i % every && n !== selected && !n.real)) continue;
      const pad = n === selected ? Math.max(s, 14 * Math.min(2.5, n.scale / dref) + 8) + 8 : s + 8;
      outlined(n.name, n.sx + pad, n.sy, '#eeede4', 'left');
      if (names) outlined(n.label, n.sx - pad, n.sy, n.real > performance.now() ? '#ffc98a' : '#d9d8cf', 'right');
    }
    ctx.globalAlpha = look.names;
    if (head.vis && !(cover && head.sy - 38 > cover[0])) { ctx.font = `500 ${fs + 9}px Newsreader, Georgia, serif`; outlined('Agents & skills', head.sx, head.sy - 38 * Math.max(1, zoom * 0.8), '#eeede4', 'center'); }
    ctx.globalAlpha = 1;
    if (selected && selected.vis) { ctx.beginPath(); ctx.arc(selected.sx, selected.sy, 14 * Math.min(2.5, selected.scale / dref) + 8, 0, 7); ctx.lineWidth = 2; ctx.strokeStyle = '#5ac8ff'; ctx.stroke(); }
  }

  function resize() {
    W = innerWidth; H = innerHeight; D = Math.min(devicePixelRatio || 1, 3840 / W);
    for (const c of [glc, ovc]) { c.width = Math.round(W * D); c.height = Math.round(H * D); }
    if (G) targets();
  }
  let fly = null, frames = 0, fpsAt = 0;
  function frame(now) {
    requestAnimationFrame(frame);
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    const ease = still ? 1 : 1 - Math.exp(-4 * dt);
    for (const k of Object.keys(look)) look[k] += (goal[k] - look[k]) * ease;
    if (fly) { yaw += (fly[0] - yaw) * ease; pitch += (fly[1] - pitch) * ease; dist += (fly[2] - dist) * ease; if (Math.abs(fly[2] - dist) < 1) fly = null; }
    if (!paused) step(dt);
    const dref = project();
    if (G) drawGL(dref);
    drawOver(dref);
    frames++;
    if (now - fpsAt > 1000) { Scene.fps = Math.round(frames * 1000 / (now - fpsAt)); frames = 0; fpsAt = now; if (Scene.onTick) Scene.onTick(); }
  }

  // ---------- mouse and touch ----------
  const pts = new Map(); let moved = 0, pinch = 0;
  ovc.addEventListener('pointerdown', (e) => { ovc.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); if (pts.size === 1) moved = 0; pinch = 0; if (document.activeElement) document.activeElement.blur(); });
  ovc.addEventListener('pointermove', (e) => {
    const p = pts.get(e.pointerId); if (!p) return;
    const dx = e.clientX - p[0], dy = e.clientY - p[1]; pts.set(e.pointerId, [e.clientX, e.clientY]); moved += Math.abs(dx) + Math.abs(dy);
    fly = null;
    if (pts.size === 1) { yaw += dx * 0.006; pitch = Math.max(-1.4, Math.min(1.4, pitch + dy * 0.006)); }
    else { const [a, b] = [...pts.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (pinch) zoomBy(pinch / d); pinch = d; }
  });
  const up = (e) => { const had = pts.delete(e.pointerId); if (had && e.type === 'pointerup' && !pts.size && moved < 6) Scene.click(e.clientX, e.clientY); };
  ovc.addEventListener('pointerup', up); ovc.addEventListener('pointercancel', up);
  ovc.addEventListener('wheel', (e) => { e.preventDefault(); zoomBy(Math.exp(e.deltaY * 0.001)); }, { passive: false });
  const zoomBy = (k) => { fly = null; dist = Math.max(500, Math.min(3500, dist * k)); };

  window.Scene = {
    fps: 0, acts, mid, left, right,
    setLabels(list) { mid.forEach((n, i) => { n.label = list[i] || ''; }); },
    // A real event: light up the neuron with this name.
    fire(label) { const n = mid.find((m) => m.label === label); if (n) { fire(n, true); n.real = performance.now() + 2500; } },
    burst() { left.forEach((n) => fire(n)); },
    click(x, y) {
      let best = null, bd = 1e9;
      for (const n of all) { const d = Math.hypot(n.sx - x, n.sy - y); if (n.vis && d < Math.max(14, 14 * n.scale) && d < bd) { best = n; bd = d; } }
      selected = best; if (best) fire(best); if (Scene.onSelect) Scene.onSelect(best);
    },
    select(label) { selected = mid.find((m) => m.label === label) || null; if (selected) fire(selected); if (Scene.onSelect) Scene.onSelect(selected); },
    nextAct(i) { const k = Object.keys(ACTS); acts[i] = k[(k.indexOf(acts[i]) + 1) % k.length]; return acts[i]; },
    zoomBy, reset() { fly = [...home]; spin = 0; },
    view(m, shift) {
      const [d, wide] = fit(shift);
      home = [HOME[0], HOME[1], d]; fly = [...home]; mode = m;
      goal = { dim: m === 'idle' ? 0.72 : 0.85, names: 1, shift, wide };
      const r = m === 'idle' && document.getElementById('form').getBoundingClientRect();
      cover = r ? [r.top - 14, r.bottom + 14] : null;
    },
    pause() { paused = !paused; return paused; },
    get selected() { return selected; }, get signals() { return signals.length; },
  };
  resize(); addEventListener('resize', resize);
  if (gl) {
    try { setupGL(); } catch (err) { G = null; console.error('background graphics: ' + err.message); }
    glc.addEventListener('webglcontextlost', (e) => { e.preventDefault(); G = null; });
    glc.addEventListener('webglcontextrestored', setupGL);
  }
  requestAnimationFrame((t) => { last = fpsAt = t; frame(t); });
}
