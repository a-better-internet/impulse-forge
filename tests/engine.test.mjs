// Engine acceptance tests [N] — extracts the engine from index.html and runs it in a bare vm (no DOM).
// Run: node tests/engine.test.mjs
import fs from 'fs';
import vm from 'vm';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const m = html.match(/<script type="text\/plain" id="engine-src">([\s\S]*?)<\/script>/);
if (!m) throw new Error('engine-src block not found');
const sandbox = { console, Math, setTimeout, performance };
vm.createContext(sandbox);
vm.runInContext(m[1] + '\n;this.Engine = Engine;', sandbox);
const E = sandbox.Engine;
const FS = 48000;

const results = [];
async function test(id, name, fn) {
  const t = performance.now();
  try { const info = await fn(); results.push([id, true, name, info || '', performance.now() - t]); }
  catch (e) { results.push([id, false, name, e.message, performance.now() - t]); }
}
function assert(c, msg) { if (!c) throw new Error(msg); }
const db = x => 10 * Math.log10(x);
const fmt = (a, d = 2) => a.map(v => v == null ? '—' : v.toFixed(d)).join(' ');
function freeField(lis, extra = {}) {
  const s = E.preset('shoebox');
  s.shapes = []; s.portals = []; s.H = 1000; s.floor = 'open'; s.ceil = 'open';
  s.src = { x: 0, y: 0, z: 500 }; s.lis = Object.assign({ z: 500, yaw: 0 }, lis);
  return Object.assign(s, extra);
}
function ismTaps(scene, order) {
  const ctx = E.prepare(scene, { bloomDb: 12 });
  const tree = E.buildIsmTree(ctx.walls, ctx.src, order, ctx.bloomLin);
  const paths = E.validatePaths(tree, ctx.walls, ctx.src, ctx.lis);
  return { ctx, tree, paths, taps: E.expandVertical(paths, ctx, tree.orderUsed) };
}
function bandEnergy(ir, fs, band, t0, t1) {
  const y = E.octaveFilter(ir, fs, E.BANDS[band]);
  let e = 0; for (let i = Math.floor(t0 * fs); i < Math.min(y.length, Math.floor(t1 * fs)); i++) e += y[i] * y[i];
  return e;
}

/* ------------------------------------------------------------------------ */
await test('AC1', 'engine runs without DOM; renders are deterministic', async () => {
  assert(typeof sandbox.document === 'undefined' && typeof sandbox.window === 'undefined', 'DOM globals present');
  const a = await E.render(E.preset('shoebox'), { fs: FS }), b = await E.render(E.preset('shoebox'), { fs: FS });
  assert(a.irL.length === b.irL.length, 'length differs');
  for (let i = 0; i < a.irL.length; i++) if (a.irL[i] !== b.irL[i] || a.irR[i] !== b.irR[i]) throw new Error('sample ' + i + ' differs');
  return `${a.irL.length} samples identical`;
});

await test('AC2', '2.5D ISM equals analytic 3D shoebox ISM (order 2)', () => {
  const sc = E.preset('shoebox');
  const { taps, ctx } = ismTaps(sc, 2);
  const Lx = 6, Ly = 4, H = sc.H, s = ctx.src, l = ctx.lis;
  const aw = ctx.walls[0].alpha, af = ctx.floorMat.a, ac = ctx.ceilMat.a;
  const img = (n, L, x) => n * L + (n % 2 === 0 ? x : L - x);
  const ref = [];
  for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) for (let k = -2; k <= 2; k++) {
    if (Math.abs(i) + Math.abs(j) + Math.abs(k) > 2) continue;
    const dx = img(i, Lx, s.x) - l.x, dy = img(j, Ly, s.y) - l.y, dz = img(k, H, s.z) - l.z;
    const r = Math.hypot(dx, dy, dz);
    const nf = k > 0 ? Math.floor(k / 2) : Math.ceil(-k / 2), nc = Math.abs(k) - nf;
    const g = [];
    for (let b = 0; b < 6; b++) g.push(Math.sqrt(Math.pow(1 - aw[b], Math.abs(i) + Math.abs(j)) * Math.pow(1 - af[b], nf) * Math.pow(1 - ac[b], nc)) / r * Math.exp(-E.AIR_M[b] * r / 2));
    ref.push({ t: r / E.C, g });
  }
  assert(taps.length === ref.length, `count ${taps.length} vs ${ref.length}`);
  const A = taps.slice().sort((a, b) => a.t - b.t || a.g[0] - b.g[0]), B = ref.sort((a, b) => a.t - b.t || a.g[0] - b.g[0]);
  for (let n = 0; n < A.length; n++) {
    assert(Math.abs(A[n].t - B[n].t) * FS < 1, `tap ${n} time ${A[n].t} vs ${B[n].t}`);
    for (let b = 0; b < 6; b++) assert(Math.abs(A[n].g[b] - B[n].g[b]) < 1e-6, `tap ${n} band ${b} gain`);
  }
  return `${A.length} images match`;
});

await test('AC3', 'L-apartment: direct path occluded; no leg crosses another wall', () => {
  const { taps, paths, ctx } = ismTaps(E.preset('apartment'), 3);
  assert(!taps.some(t => t.order === 0), 'direct path reported');
  const walls = ctx.walls;
  let legs = 0;
  for (const p of paths) for (const [x0, y0, x1, y1] of p.legs) {
    legs++;
    for (const w of walls) {
      const rx = x1 - x0, ry = y1 - y0, ex = w.bx - w.ax, ey = w.by - w.ay, den = rx * ey - ry * ex;
      if (Math.abs(den) < 1e-12) continue;
      const t = ((w.ax - x0) * ey - (w.ay - y0) * ex) / den, u = ((w.ax - x0) * ry - (w.ay - y0) * rx) / den;
      if (t > 1e-6 && t < 1 - 1e-6 && u > 1e-6 && u < 1 - 1e-6) throw new Error('leg crosses wall ' + w.key);
    }
  }
  return `${paths.length} paths, ${legs} legs clear`;
});

await test('AC4', 'moving the listener 1 m changes the first 50 ms', async () => {
  const a = E.preset('shoebox'), b = E.preset('shoebox'); b.lis.x -= 1;
  const ra = await E.render(a, { fs: FS }), rb = await E.render(b, { fs: FS });
  const n = Math.round(0.05 * FS);
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < n; i++) { sab += ra.irL[i] * rb.irL[i]; saa += ra.irL[i] ** 2; sbb += rb.irL[i] ** 2; }
  const ncc = sab / Math.sqrt(saa * sbb);
  assert(ncc < 0.9, 'NCC ' + ncc.toFixed(3));
  // direct arrival matches geometry
  const d = Math.hypot(a.src.x - b.lis.x, a.src.y - b.lis.y, a.src.z - b.lis.z);
  // first arrival above half the direct amplitude (floor+ceiling taps can coincide and be larger)
  let pi = -1; for (let i = 0; i < n; i++) if (Math.max(Math.abs(rb.irL[i]), Math.abs(rb.irR[i])) > 0.5 / d) { pi = i; break; }
  assert(Math.abs(pi - d / E.C * FS) < 0.5e-3 * FS, `direct at ${pi} vs ${(d / E.C * FS).toFixed(1)}`);
  return 'NCC ' + ncc.toFixed(3);
});

await test('AC5', 'Sabine / Eyring match hand calculations', () => {
  const M = E.MATERIALS;
  const check = (sc, V, parts) => {
    const r = E.sabine(sc);
    for (let b = 0; b < 6; b++) {
      let A = 0, S = 0; for (const [area, mat] of parts) { A += area * M[mat].a[b]; S += area; }
      const sab = 0.161 * V / (A + 4 * E.AIR_M[b] * V), ey = 0.161 * V / (-S * Math.log(1 - A / S) + 4 * E.AIR_M[b] * V);
      assert(Math.abs(r.sabine[b] - sab) < 1e-6 && Math.abs(r.eyring[b] - ey) < 1e-6, `band ${b}: ${r.sabine[b]} vs ${sab}`);
    }
  };
  const a = E.preset('shoebox');
  check(a, 72, [[60, 'plaster'], [24, 'wood'], [24, 'plaster']]);
  const b = E.preset('shoebox'); b.shapes.push(E.mkShape('p', 'polyline', [[3, 0.5], [3, 2.5]], 'glass', false));
  check(b, 72, [[60, 'plaster'], [24, 'wood'], [24, 'plaster'], [2 * 2 * 3, 'glass']]);
  const c = E.preset('shoebox'); c.shapes.push(E.mkShape('q', 'pillar', E.pillarPts(3, 2, 1, 1), 'brick'));
  check(c, 69, [[60, 'plaster'], [23, 'wood'], [23, 'plaster'], [12, 'brick']]);
  return '3 rooms × 6 bands';
});

await test('AC6', 'calibration: free-field 1/r²; ISM vs specular rays in 10–40 ms', async () => {
  const sc = freeField({ x: 5, y: 0 });
  const ctx = E.prepare(sc, { bloomDb: 12 });
  const rt = await E.traceRays(ctx, { rays: 60000, tMax: 0.1, seed: 7, ismOrder: 0, includeDirect: true });
  let e = 0; for (const v of rt.hist[2]) e += v;
  const errA = db(e * 25);
  assert(Math.abs(errA) < 1, 'free field ' + errA.toFixed(2) + ' dB');
  // (b) shoebox with scattering 0: high-order ISM vs specular rays
  const s = E.preset('shoebox'); for (const k in s.mats) s.mats[k].s = 0;
  const { taps, tree } = ismTaps(s, 8);
  const c2 = E.prepare(s, { bloomDb: 12 });
  const rr = await E.traceRays(c2, { rays: 20000, tMax: 0.1, seed: 3, ismOrder: 99, includeDirect: true });
  const out = [];
  for (const b of [1, 2, 3]) {
    let ei = 0; for (const t of taps) if (t.t >= 0.01 && t.t < 0.04) ei += t.g[b] ** 2;
    let er = 0; for (let i = 10; i < 40; i++) er += rr.hist[b][i];
    const d = db(er / ei); out.push(d);
    assert(Math.abs(d) < 2, `band ${b}: rays vs ISM ${d.toFixed(2)} dB (order ${tree.orderUsed})`);
  }
  return `free field ${errA.toFixed(2)} dB; rays−ISM ${fmt(out)} dB (ISM order ${tree.orderUsed})`;
});

await test('AC7', 'RT60 estimator on synthetic decay (T = 2 s)', () => {
  const rng = E.mulberry32(5), n = 4 * FS, x = new Float64Array(n);
  for (let i = 0; i < n; i++) x[i] = E.gauss(rng) * Math.pow(10, -3 * (i / FS) / 2.0);
  const r = E.measureRT60(x, FS);
  for (const v of r) assert(v && Math.abs(v - 2) / 2 < 0.05, 'measured ' + fmt(r));
  return fmt(r);
});

await test('AC8', 'crossfade: ISM-only vs ray-only band energy before t_mix within ±2 dB (cathedral ±3 dB)', async () => {
  const out = [];
  for (const id of ['shoebox', 'cathedral']) {
    const sc = E.preset(id);
    const { taps, tree, ctx } = ismTaps(sc, 3);
    const r = await E.render(sc, { fs: FS });
    const t0 = r.t0, tc = t0 + r.tMix, w = r.crossWidth;
    const rr = await E.traceRays(ctx, { rays: 20000, tMax: 0.4, seed: 11, ismOrder: -1, includeDirect: true });
    for (const b of [2, 3]) {
      // compare over the early side of the crossfade, where the order-N ISM is still complete
      const a0 = tc - w, a1 = tc;
      let ei = 0; for (const t of taps) if (t.t >= a0 && t.t < a1) ei += t.g[b] ** 2;
      let er = 0; for (let i = Math.floor(a0 * 1000); i < Math.ceil(a1 * 1000); i++) er += rr.hist[b][i];
      const d = db(er / ei); out.push(`${id} ${E.BANDS[b]}: ${d.toFixed(2)}`);
      const lim = id === 'cathedral' ? 3 : 2;   // see SPEC AC8: sparse early arrivals in very large rooms
      assert(Math.abs(d) < lim, `${id} band ${b}: ${d.toFixed(2)} dB (order ${tree.orderUsed})`);
    }
  }
  return out.join('; ');
});

let cathedral;
await test('AC9', 'cathedral RT60 within 20 % of Sabine (500 Hz, 1 kHz), ±35 % all bands', async () => {
  const r = cathedral = await E.render(E.preset('cathedral'), { fs: FS });
  const rel = r.rt60.map((v, b) => v / r.sabine[b] - 1);
  assert(Math.abs(rel[2]) <= 0.2 && Math.abs(rel[3]) <= 0.2, 'mid bands ' + fmt(rel));
  assert(rel.every(v => Math.abs(v) <= 0.35), 'bands ' + fmt(rel));
  assert(r.rt60[5] < r.rt60[3], '4k not shorter than 1k');
  return `measured ${fmt(r.rt60)} s vs Sabine ${fmt(r.sabine)} s (order ${r.orderUsed}, ${r.ms.toFixed(0)} ms)`;
});

await test('AC10', 'air absorption on a 100 m path', () => {
  const { taps } = ismTaps(freeField({ x: 100, y: 0 }), 0);
  const t = taps[0];
  const ratio = t.g[5] / t.g[0], want = Math.exp(-(E.AIR_M[5] - E.AIR_M[0]) * 50);
  assert(Math.abs(ratio / want - 1) < 0.01, ratio + ' vs ' + want);
  return ratio.toFixed(4);
});

await test('AC11', 'binaural ITD/ILD and decorrelated tail', async () => {
  // source 90° to the left: listener faces +x, source on +y
  const sc = freeField({ x: 0, y: -3, yaw: 0 });
  const r = await E.render(sc, { fs: FS, rays: 1000 });
  const pk = ir => { let m = 0, k = 0; for (let i = 0; i < 0.03 * FS; i++) if (Math.abs(ir[i]) > m) { m = Math.abs(ir[i]); k = i; } return k; };
  const itd = (pk(r.irR) - pk(r.irL)) / FS * 1000;
  assert(itd >= 0.6 && itd <= 0.7, 'ITD ' + itd.toFixed(3) + ' ms');
  const t0 = 3 / E.C - 0.005, t1 = t0 + 0.02;
  const ild = db(bandEnergy(r.irL, FS, 5, t0, t1) / bandEnergy(r.irR, FS, 5, t0, t1));
  assert(ild >= 12, 'ILD 4k ' + ild.toFixed(1));
  const sc2 = freeField({ x: 3, y: 0, yaw: 180 });
  const r2 = await E.render(sc2, { fs: FS, rays: 1000 });
  const itd2 = Math.abs(pk(r2.irR) - pk(r2.irL));
  const ild2 = Math.abs(db(bandEnergy(r2.irL, FS, 5, t0, t1) / bandEnergy(r2.irR, FS, 5, t0, t1)));
  assert(itd2 < 1 && ild2 < 0.5, 'ahead ITD ' + itd2 + ' ILD ' + ild2);
  // tail correlation (shoebox, after 200 ms, 500 Hz high-pass)
  const rs = await E.render(E.preset('shoebox'), { fs: FS });
  const hp = x => { const q = { b0: 0, b1: 0, b2: 0, a1: 0, a2: 0 }; void q; const w0 = 2 * Math.PI * 500 / FS, al = Math.sin(w0) / Math.SQRT2, cw = Math.cos(w0), a0 = 1 + al; return E.biquadRun(x, { b0: (1 + cw) / 2 / a0, b1: -(1 + cw) / a0, b2: (1 + cw) / 2 / a0, a1: -2 * cw / a0, a2: (1 - al) / a0 }); };
  const a = hp(rs.irL.subarray(Math.floor(0.2 * FS))), b = hp(rs.irR.subarray(Math.floor(0.2 * FS)));
  let sab = 0, saa = 0, sbb = 0; for (let i = 0; i < a.length; i++) { sab += a[i] * b[i]; saa += a[i] ** 2; sbb += b[i] ** 2; }
  const corr = sab / Math.sqrt(saa * sbb);
  assert(Math.abs(corr) < 0.3, 'tail correlation ' + corr.toFixed(3));
  return `ITD ${itd.toFixed(3)} ms, ILD@4k ${ild.toFixed(1)} dB, ahead ITD ${itd2} smp / ILD ${ild2.toFixed(2)} dB, tail corr ${corr.toFixed(3)}`;
});

await test('AC12', 'fuzz: 50 random impossible scenes stay finite and bounded', async () => {
  const rng = E.mulberry32(99);
  const mats = E.MAT_ORDER;
  let worst = '';
  for (let n = 0; n < 50; n++) {
    const sc = E.preset('shoebox'); sc.shapes = []; sc.portals = [];
    const k = 3 + Math.floor(rng() * 5), cx = 10, cy = 10, R = 3 + rng() * 12, pts = [];
    for (let i = 0; i < k; i++) { const a = i / k * 2 * Math.PI, rr = R * (0.6 + 0.4 * rng()); pts.push([cx + rr * Math.cos(a), cy + rr * Math.sin(a)]); }
    const sh = E.mkShape('r', 'room', pts, 'plaster');
    sh.segs.forEach(s => { s.mat = mats[Math.floor(rng() * mats.length)]; if (rng() < 0.2) s.delay = 10 + rng() * 1990; if (rng() < 0.2) s.disp = (rng() * 2 - 1) * 50; });
    sc.shapes.push(sh);
    if (rng() < 0.6) sc.portals.push({ a: 'r:0', b: 'r:' + (1 + Math.floor(rng() * (k - 1))), gain: rng(), flip: rng() < 0.5 });
    sc.mats.amplifier.a = sc.mats.amplifier.a.map(() => -0.5 * rng());
    sc.H = 2 + rng() * 20; sc.src = { x: cx + 0.3, y: cy - 0.2, z: 1.5 }; sc.lis = { x: cx - 0.5, y: cy + 0.4, z: 1.5, yaw: 0 };
    if (rng() < 0.3) sc.override = { mat: 'amplifier', floorCeil: rng() < 0.5 };
    const r = await E.render(sc, { fs: 24000, rays: 1500 });
    assert(r.len <= 12 + 1e-9, 'too long');
    let pk = 0, tail = 0; const nT = Math.floor(0.01 * r.fs);
    for (const ch of [r.irL, r.irR]) for (let i = 0; i < ch.length; i++) { assert(isFinite(ch[i]), 'non-finite'); pk = Math.max(pk, Math.abs(ch[i])); if (i >= ch.length - nT) tail = Math.max(tail, Math.abs(ch[i])); }
    assert(Math.max(...r.energy) <= E.ENERGY_CAP * 1.0001, 'energy ' + r.energy);
    assert(tail <= pk * 1e-3 + 1e-12, `scene ${n}: last 10 ms at ${(20 * Math.log10(tail / pk)).toFixed(1)} dB`);
    worst = `max len ${r.len.toFixed(1)} s`;
  }
  return '50 scenes ok';
});

await test('AC13', 'amplifying room blooms, then decays naturally', async () => {
  const sc = E.preset('shoebox'); sc.override = { mat: 'amplifier', floorCeil: true };
  const r = await E.render(sc, { fs: FS });
  const lv = (t) => { let e = 0; const a = Math.floor(t * FS), b = a + Math.floor(0.05 * FS); for (let i = a; i < Math.min(b, r.irL.length); i++) e += r.irL[i] ** 2; return db(e + 1e-30); };
  const early = lv(r.t0 + 0.02);
  let best = -Infinity, bestT = 0; for (let t = r.t0 + 0.05; t < r.len - 0.05; t += 0.01) { const v = lv(t); if (v > best) { best = v; bestT = t; } }
  assert(best > early, `no bloom: ${best.toFixed(1)} vs ${early.toFixed(1)}`);
  assert(!r.flags.includes('energy capped') && !r.flags.includes('length capped'), 'flags ' + r.flags);
  assert(r.len < 12, 'len ' + r.len);
  return `peak +${(best - early).toFixed(1)} dB at ${(bestT * 1000).toFixed(0)} ms; length ${r.len.toFixed(2)} s`;
});

await test('AC14', 'time wall adds its delay to first-order taps', () => {
  const a = E.preset('shoebox'), b = E.preset('shoebox');
  b.shapes[0].segs[0].delay = 500;
  const ta = ismTaps(a, 1).taps, tb = ismTaps(b, 1).taps;
  const pick = taps => taps.filter(t => t.n2 === 1 && t.order === 1);
  const A = pick(ta), B = pick(tb);
  const delayed = B.filter(t => t.extra[0] > 0);
  assert(delayed.length === 1, 'delayed taps ' + delayed.length);
  const base = A.find(t => Math.abs(t.t - delayed[0].t) < 1e-9);
  assert(base && Math.abs(delayed[0].extra[2] - 0.5) * FS < 1, 'delay');
  assert(Math.abs(base.g[2] - delayed[0].g[2]) < 1e-12, 'gain changed');
  return 'tap at t_geom + 500 ms';
});

await test('AC15', 'dispersive wall delays low bands relative to high', () => {
  const b = E.preset('shoebox'); b.shapes[0].segs[0].disp = 20;
  const t = ismTaps(b, 1).taps.find(t => t.extra[0] > 0);
  const d = t.extra.map(v => v * 1000);
  assert(Math.abs((d[0] - d[5]) - 20) < 1000 / FS, 'spread ' + fmt(d));
  for (let k = 0; k < 6; k++) assert(Math.abs(d[k] - 20 * (5 - k) / 5) < 1e-9, 'band ' + k);
  return 'band delays ' + fmt(d, 1) + ' ms';
});

await test('AC16', 'corridor portal images at x = 8 ± 30k with gain 0.85 per hop', () => {
  const sc = E.preset('corridor');
  const { paths, ctx } = ismTaps(sc, 3);
  const portals = paths.filter(p => p.node.special && Math.abs(p.iy - 1.5) < 1e-9);
  const xs = portals.map(p => p.ix).sort((a, b) => a - b);
  for (const x of xs) assert(Math.abs(((x - 8) / 30) - Math.round((x - 8) / 30)) < 1e-9, 'image at ' + x);
  for (const want of [38, -22, 68, -52]) assert(xs.some(x => Math.abs(x - want) < 1e-9), 'missing image ' + want);
  const p1 = portals.find(p => Math.abs(p.ix - 38) < 1e-9);
  assert(Math.abs(Math.sqrt(p1.node.eg[0]) - 0.85) < 1e-12, 'gain ' + Math.sqrt(p1.node.eg[0]));
  void ctx;
  return 'axial images ' + xs.join(', ');
});

await test('AC17', 'infinite corridor: 87.5 ms loop, decays to −60 dB, no energy cap', async () => {
  const r = await E.render(E.preset('corridor'), { fs: FS });
  // autocorrelation of the echogram after 50 ms
  // normalise each 1 ms energy bin by its ±50 ms local mean (removes the decay), then autocorrelate
  const lin = Array.from(r.echogram, v => Math.pow(10, v / 10)).slice(30, 800);
  const y = lin.map((v, i) => { let s = 0, c = 0; for (let k = Math.max(0, i - 50); k < Math.min(lin.length, i + 50); k++) { s += lin[k]; c++; } return v / (s / c) - 1; });
  let best = -Infinity, lag = 0;
  for (let L = 60; L <= 120; L++) { let s = 0; for (let i = 0; i + L < y.length; i++) s += y[i] * y[i + L]; if (s > best) { best = s; lag = L; } }
  assert(Math.abs(lag - 87.5) <= 1, 'loop lag ' + lag);
  assert(!r.flags.includes('energy capped') && !r.flags.includes('length capped'), 'flags ' + r.flags);
  const mono = r.irL;
  let tot = 0; for (const v of mono) tot += v * v;
  let acc = 0, t60 = null; for (let i = mono.length - 1; i >= 0; i--) { acc += mono[i] ** 2; if (acc / tot > 1e-6 && t60 == null) t60 = i / FS; }
  assert(t60 != null && t60 < 12, 'Schroeder −60 dB at ' + t60);
  return `loop ${lag} ms, −60 dB at ${t60.toFixed(2)} s, length ${r.len.toFixed(2)} s`;
});

await test('AC18', 'rubber cathedral is dead; clearing the override restores materials', async () => {
  const sc = E.preset('rubberCathedral');
  const r = await E.render(sc, { fs: FS });
  assert(r.rt60[2] < 1.2, 'RT60 500 Hz ' + r.rt60[2]);
  sc.override.mat = null;
  const c = E.preset('cathedral');
  assert(JSON.stringify(sc.shapes) === JSON.stringify(c.shapes), 'walls changed');
  return `RT60 ${fmt(r.rt60)} s`;
});

await test('AC22', 'WAV: IEEE float, 2 ch, 32 bit, consistent chunks', () => {
  const L = Float32Array.from({ length: 1000 }, (_, i) => Math.sin(i / 10)), R = L.map(v => -v);
  const buf = E.encodeWav([L, R], 44100), v = new DataView(buf);
  const str = (o, n) => String.fromCharCode(...new Uint8Array(buf, o, n));
  assert(str(0, 4) === 'RIFF' && v.getUint32(4, true) === buf.byteLength - 8 && str(8, 4) === 'WAVE', 'RIFF');
  assert(str(12, 4) === 'fmt ' && v.getUint16(20, true) === 3 && v.getUint16(22, true) === 2 && v.getUint32(24, true) === 44100, 'fmt');
  assert(v.getUint32(28, true) === 44100 * 8 && v.getUint16(32, true) === 8 && v.getUint16(34, true) === 32, 'rates');
  const fo = 12 + 8 + v.getUint32(16, true);
  assert(str(fo, 4) === 'fact' && v.getUint32(fo + 8, true) === 1000, 'fact');
  assert(str(fo + 12, 4) === 'data' && v.getUint32(fo + 16, true) === 8000, 'data');
  for (let i = 0; i < 1000; i++) assert(v.getFloat32(fo + 20 + i * 8, true) === L[i] && v.getFloat32(fo + 24 + i * 8, true) === R[i], 'sample ' + i);
  return buf.byteLength + ' bytes';
});

await test('AC27', 'test sounds: finite, −1 dBFS peak, sweep 50 Hz → 16 kHz', () => {
  const durs = { clap: 0.12, snare: 0.35, voice: 1.6, sweep: 2, sine: 2 };
  for (const k of Object.keys(durs)) {
    const x = E.testSound(k, FS);
    let pk = 0; for (const v of x) { assert(isFinite(v), k + ' non-finite'); pk = Math.max(pk, Math.abs(v)); }
    assert(Math.abs(20 * Math.log10(pk) + 1) < 0.1, k + ' peak ' + 20 * Math.log10(pk));
    assert(Math.abs(x.length / FS - durs[k]) < 0.002, k + ' duration');
  }
  const x = E.testSound('sweep', FS);
  const zc = (t0, t1) => { let n = 0; for (let i = Math.floor(t0 * FS) + 1; i < t1 * FS; i++) if ((x[i - 1] < 0) !== (x[i] < 0)) n++; return n / 2 / (t1 - t0); };
  // mean frequency of an exponential sweep over [t0,t1] = f1·T/(k·Δt)·(e^{k t1/T} − e^{k t0/T})
  const k = Math.log(320), mf = (t0, t1) => 50 * 2 / (k * (t1 - t0)) * (Math.exp(k * t1 / 2) - Math.exp(k * t0 / 2));
  const f0 = zc(0.02, 0.5), f1 = zc(1.9, 1.98);
  const want0 = mf(0.02, 0.5), want1 = mf(1.9, 1.98);
  assert(Math.abs(f0 / want0 - 1) < 0.05 && Math.abs(f1 / want1 - 1) < 0.05, `sweep ${f0.toFixed(0)} / ${f1.toFixed(0)} Hz`);
  return 'all four sounds ok';
});


await test('R1', 'regression: portal flip invalidates the image-source cache', async () => {
  const sc = E.preset('corridor');
  await E.render(sc, { fs: 24000, rays: 1000 });
  sc.portals[0].flip = true;
  const warm = await E.render(sc, { fs: 24000, rays: 1000 });
  await E.render(E.preset('shoebox'), { fs: 24000, rays: 1000 });      // evict
  const cold = await E.render(sc, { fs: 24000, rays: 1000 });
  assert(warm.irL.length === cold.irL.length && warm.irL.every((v, i) => v === cold.irL[i]), 'flipped render depends on cache state');
  return 'warm = cold after flip';
});

await test('R2', 'regression: "include direct" off keeps portal loop echoes', async () => {
  const r = await E.render(E.preset('corridor'), { fs: FS, includeDirect: false, rays: 2000 });
  assert(!r.stems.some(s => Math.abs(s[0] - 6 / E.C) < 2e-4), 'direct sound still present');
  assert(r.stems.some(s => Math.abs(s[0] - 24 / E.C) < 2e-4), 'axial portal echo at 70 ms missing');
  return 'direct removed, 70 ms echo kept';
});

await test('R3', 'regression: unequal portal — the unmapped part of A reflects (ISM)', () => {
  const sc = E.preset('shoebox');
  sc.shapes = [E.mkShape('r', 'room', [[0, 0], [10, 0], [10, 2], [10, 4], [0, 4]], 'plaster')];
  sc.portals = [{ a: 'r:4', b: 'r:1', gain: 0.9, flip: false }];   // west 4 m ↔ east-lower 2 m (maps y 1…3)
  sc.src = { x: 2, y: 3.6, z: 1.5 }; sc.lis = { x: 2, y: 3.4, z: 1.5, yaw: 0 };
  const { paths, ctx } = ismTaps(sc, 1);
  const west = ctx.walls.find(w => w.key === 'r:4').idx;
  const refl = paths.find(p => p.node.order === 1 && p.node.hops === 0 && p.node.wall === west);
  assert(refl, 'no reflection off the unmapped upper part of the portal wall');
  const hitY = refl.legs[0][3];
  assert(hitY > 3, 'reflection point y=' + hitY.toFixed(2) + ' should be above the mapped band');
  return 'reflection at y=' + hitY.toFixed(2);
});

/* ------------------------------------------------------------------------ */
let fail = 0;
for (const [id, ok, name, info, ms] of results) {
  if (!ok) fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id.padEnd(5)} ${name} (${ms.toFixed(0)} ms)${info ? '\n      ' + info : ''}`);
}
console.log(`\n${results.length - fail}/${results.length} passed`);
process.exit(fail ? 1 : 0);
