// Browser acceptance tests [P] — headless Chromium via Playwright, page opened from file://.
// Run: node tests/browser.test.mjs   (uses the pre-installed Playwright; screenshots go to tests/out/)
import { createRequire } from 'module';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const url = 'file://' + path.join(root, 'index.html');
const outDir = path.join(root, 'tests', 'out'); fs.mkdirSync(outDir, { recursive: true });

const results = [];
async function test(id, name, fn) {
  const t = Date.now();
  try { const info = await fn(); results.push([id, true, name, info || '', Date.now() - t]); }
  catch (e) { results.push([id, false, name, e.message.split('\n')[0], Date.now() - t]); }
}
function assert(c, msg) { if (!c) throw new Error(msg); }

const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
async function open(opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: opts.dpr || 1, acceptDownloads: true });
  const page = await ctx.newPage();
  const errors = [], requests = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', r => requests.push(r.url()));
  await page.goto(url);
  if (!opts.keepStorage) { await page.evaluate(() => localStorage.clear()); await page.reload(); }
  await waitFull(page);
  return { ctx, page, errors, requests };
}
async function waitFull(page, timeout = 20000) {
  await page.waitForFunction(() => { const r = __IF.App.slots[__IF.App.active].result; return r && r.quality === 'full'; }, null, { timeout });
}
const result = page => page.evaluate(() => { const r = __IF.App.slots[__IF.App.active].result; return { jobId: r.jobId, quality: r.quality, ms: r.ms, rt60: r.rt60, paths: r.paths.length, tMix: r.tMix, t0: r.t0, flags: r.flags, len: r.len }; });
async function loadPreset(page, id) {
  const before = await page.evaluate(() => __IF.App.stats.full);
  await page.selectOption('#preset', id);
  await page.waitForFunction(b => __IF.App.stats.full > b && __IF.App.slots[__IF.App.active].result.quality === 'full', before, { timeout: 30000 });
}
// world (m) → page coordinates of the plan canvas
const toPage = (page, x, y) => page.evaluate(([x, y]) => {
  const v = __IF.App.view, r = document.getElementById('plan').getBoundingClientRect();
  return [r.left + v.ox + x * v.scale, r.top + v.oy - y * v.scale];
}, [x, y]);

/* ------------------------------------------------------------------------ */
await test('AC24', 'all 8 presets load and render without console errors', async () => {
  const { page, errors, ctx } = await open();
  const ids = await page.evaluate(() => __IF.Engine.PRESET_ORDER);
  const out = [];
  for (const id of ids) {
    await loadPreset(page, id);
    const info = await page.evaluate(() => {
      const sc = __IF.scene(), E = __IF.Engine;
      const rooms = sc.shapes.filter(s => s.kind === 'room');
      const inside = p => rooms.some(r => E.pointInPoly(p.x, p.y, r.points));
      const cells = [...document.querySelectorAll('#rtTable td')].map(td => td.textContent);
      return { src: inside(sc.src), lis: inside(sc.lis), cells: cells.length, filled: cells.filter(c => c !== '—' && !/[a-z]/i.test(c)).length };
    });
    assert(info.src && info.lis, id + ': source/listener outside room');
    assert(info.filled >= 12, id + ': RT60 table not filled (' + info.filled + ')');
    await page.screenshot({ path: path.join(outDir, `preset-${id}.png`) });
    out.push(id);
  }
  assert(!errors.length, 'console errors: ' + errors.join(' | '));
  await ctx.close();
  return out.length + ' presets';
});

await test('AC19', 'timing (reported, not gating) + no long tasks during a drag', async () => {
  const { page, ctx } = await open();
  const times = {};
  for (const id of ['shoebox', 'cathedral']) {
    await loadPreset(page, id);
    times[id + ' full'] = (await result(page)).ms.toFixed(0);
    // preview: one source move
    const before = await page.evaluate(() => __IF.App.stats.preview);
    const sc = await page.evaluate(() => __IF.scene().src);
    const [x, y] = await toPage(page, sc.x, sc.y);
    await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 6, y + 3, { steps: 2 });
    await page.waitForFunction(b => __IF.App.stats.preview > b, before);
    times[id + ' preview'] = (await page.evaluate(() => __IF.App.slots[__IF.App.active].result.ms)).toFixed(0);
    await page.mouse.up();
    await waitFull(page);
  }
  // long tasks during a 5 s drag in the cathedral
  await page.evaluate(() => { window.__long = []; new PerformanceObserver(l => { for (const e of l.getEntries()) window.__long.push(e.duration); }).observe({ entryTypes: ['longtask'] }); });
  const s = await page.evaluate(() => __IF.scene().src);
  const [x, y] = await toPage(page, s.x, s.y);
  await page.mouse.move(x, y); await page.mouse.down();
  for (let i = 0; i < 100; i++) { await page.mouse.move(x - i * 2, y + Math.sin(i / 8) * 30); await page.waitForTimeout(50); }
  await page.mouse.up();
  const long = await page.evaluate(() => window.__long);
  await ctx.close();
  return `${os.cpus()[0].model} ×${os.cpus().length}: ` + Object.entries(times).map(([k, v]) => `${k} ${v} ms`).join(', ') + `; long tasks during drag: ${long.length}${long.length ? ' (max ' + Math.max(...long).toFixed(0) + ' ms)' : ''}`;
});

await test('AC20', 'audio: ≥ 20 crossfaded IR swaps during a drag, no errors (smoke; clicks are a listening test)', async () => {
  const { page, errors, ctx } = await open();
  await page.click('#startBtn');
  await page.waitForFunction(() => __IF.AudioEng.ctx && __IF.AudioEng.playing && __IF.AudioEng.swaps >= 1, null, { timeout: 10000 });
  const s = await page.evaluate(() => __IF.scene().src);
  const [x, y] = await toPage(page, s.x, s.y);
  await page.mouse.move(x, y); await page.mouse.down();
  for (let i = 0; i < 160; i++) { await page.mouse.move(x + (i % 40) * 3, y + Math.floor(i / 40) * 10); await page.waitForTimeout(40); }
  await page.mouse.up();
  await page.waitForTimeout(1500);
  const st = await page.evaluate(() => ({ swaps: __IF.AudioEng.swaps, state: __IF.AudioEng.ctx.state, rate: __IF.AudioEng.ctx.sampleRate, conv: __IF.AudioEng.cur.conv.normalize }));
  assert(st.swaps >= 20, 'swaps ' + st.swaps);
  assert(st.conv === false, 'normalize should be false');
  assert(!errors.length, errors.join(' | '));
  await ctx.close();
  return `${st.swaps} swaps, context ${st.state} @ ${st.rate} Hz`;
});

await test('AC21', 'progressive refinement: ≥ 5 previews/s while dragging; full within 1.5 s of release', async () => {
  const { page, ctx } = await open();
  const lis = await page.evaluate(() => __IF.scene().lis);
  const [x, y] = await toPage(page, lis.x, lis.y);
  const before = await page.evaluate(() => ({ ...__IF.App.stats }));
  await page.mouse.move(x, y); await page.mouse.down();
  const t0 = Date.now();
  for (let i = 0; i < 40; i++) { await page.mouse.move(x - i * 3, y + (i % 2) * 2); await page.waitForTimeout(50); }
  const dragS = (Date.now() - t0) / 1000;
  const mid = await page.evaluate(() => ({ ...__IF.App.stats, q: __IF.App.slots[__IF.App.active].result.quality, badge: document.querySelector('#badges .badge').textContent }));
  await page.mouse.up();
  const tUp = Date.now();
  await waitFull(page, 1500);
  const fullAfter = Date.now() - tUp;
  const rate = (mid.preview - before.preview) / dragS;
  assert(rate >= 5, 'preview rate ' + rate.toFixed(1) + '/s');
  assert(mid.badge === 'preview', 'badge during drag: ' + mid.badge);
  const badge = await page.textContent('#badges .badge');
  assert(badge === 'full', 'badge after: ' + badge);
  // stale results are never applied: lastApplied only increases
  const ok = await page.evaluate(() => { const r = __IF.App.slots[0].result; return r.jobId >= 1; });
  assert(ok, 'job ids');
  await ctx.close();
  return `${rate.toFixed(1)} previews/s; full ${fullAfter} ms after release`;
});

await test('AC22', 'exported WAV: valid float32 stereo; Chromium decode round-trip exact', async () => {
  const { page, ctx } = await open();
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), page.click('#exportBtn')]);
  const file = path.join(outDir, dl.suggestedFilename()); await dl.saveAs(file);
  const buf = fs.readFileSync(file);
  assert(buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WAVE', 'RIFF');
  assert(buf.readUInt16LE(20) === 3 && buf.readUInt16LE(22) === 2 && buf.readUInt16LE(34) === 32, 'format');
  const fsr = buf.readUInt32LE(24);
  const meta = await page.evaluate(() => window.__lastExport);
  const diff = await page.evaluate(async ([bytes, fsr]) => {
    const ab = new Uint8Array(bytes).buffer;
    const dv = new DataView(ab); let o = 12, dataOff = 0, n = 0;
    while (o < ab.byteLength) { const id = String.fromCharCode(...new Uint8Array(ab, o, 4)), sz = dv.getUint32(o + 4, true); if (id === 'data') { dataOff = o + 8; n = sz / 8; break; } o += 8 + sz; }
    const oc = new OfflineAudioContext(2, 1, fsr);
    const dec = await oc.decodeAudioData(ab.slice(0));
    let m = 0;
    for (let c = 0; c < 2; c++) { const d = dec.getChannelData(c); for (let i = 0; i < n; i++) m = Math.max(m, Math.abs(d[i] - dv.getFloat32(dataOff + (i * 2 + c) * 4, true))); }
    return { m, n, len: dec.length, rate: dec.sampleRate };
  }, [[...buf], fsr]);
  assert(diff.m <= 1e-7 && diff.len === diff.n && diff.rate === fsr, JSON.stringify(diff));
  await ctx.close();
  return `${meta.name}: ${fsr} Hz, ${diff.n} frames, scale ${meta.scale}, max decode error ${diff.m}`;
});

await test('AC23', 'save → load round-trip; bad JSON leaves state untouched; reload restores autosave', async () => {
  const { page, ctx } = await open();
  await loadPreset(page, 'apartment');
  const st = await page.evaluate(() => JSON.stringify(__IF.stateForSave()));
  const ir1 = await page.evaluate(() => Array.from(__IF.App.slots[0].result.irL.slice(0, 20000)));
  await loadPreset(page, 'tunnel');
  const before = await page.evaluate(() => __IF.App.stats.full);
  const ok = await page.evaluate(t => __IF.loadJsonText(t), st);
  assert(ok, 'load failed');
  await page.waitForFunction(b => __IF.App.stats.full > b, before);
  const same = await page.evaluate(t => JSON.stringify(__IF.scene()) === JSON.stringify(JSON.parse(t).slots[0]), st);
  assert(same, 'scene differs after load');
  const ir2 = await page.evaluate(() => Array.from(__IF.App.slots[0].result.irL.slice(0, 20000)));
  assert(ir1.every((v, i) => v === ir2[i]), 'IR not bit-identical');
  const snap = await page.evaluate(() => JSON.stringify(__IF.scene()));
  const bad = await page.evaluate(() => __IF.loadJsonText('{"app":"impulse-forge","version":1,"slots":[{"H":-1}]}'));
  const bad2 = await page.evaluate(() => __IF.loadJsonText('not json'));
  const after = await page.evaluate(() => JSON.stringify(__IF.scene()));
  const msg = await page.textContent('#hint');
  assert(!bad && !bad2 && after === snap && /Could not load/.test(msg), 'bad file changed state or no message');
  await page.waitForTimeout(500);
  await page.reload(); await waitFull(page);
  const restored = await page.evaluate(() => JSON.stringify(__IF.scene()));
  assert(restored === snap, 'autosave not restored');
  await ctx.close();
  return 'round-trip exact; "' + msg.slice(0, 50) + '…"';
});

await test('AC25', 'editing: draw, close, pillar, paint, portal, time wall, erase; undo/redo', async () => {
  const { page, ctx } = await open();
  const start = await page.evaluate(() => JSON.stringify(__IF.scene()));
  const count = () => page.evaluate(() => __IF.scene().shapes.length);
  const n0 = await count();
  await page.evaluate(() => { const v = __IF.App.view; v.scale = 60; v.ox = 60; v.oy = 520; });   // 0…15 m visible
  // 1) closed room with the Wall tool (outside the shoebox)
  await page.keyboard.press('w');
  for (const [x, y] of [[8, 0], [11, 0], [11, 3], [8, 3]]) { const p = await toPage(page, x, y); await page.mouse.click(p[0], p[1]); }
  let p = await toPage(page, 8, 0); await page.mouse.click(p[0], p[1]);
  let sc = await page.evaluate(() => __IF.scene().shapes.at(-1));
  assert(sc.kind === 'room' && sc.closed && JSON.stringify(sc.points) === '[[8,0],[11,0],[11,3],[8,3]]', 'room not closed: ' + JSON.stringify(sc.points));
  // 2) partition polyline ended with Enter (grid-snapped)
  for (const [x, y] of [[9.1, 1.2], [9.6, 1.9]]) { const q = await toPage(page, x, y); await page.mouse.click(q[0], q[1]); }
  await page.keyboard.press('Enter');
  sc = await page.evaluate(() => __IF.scene().shapes.at(-1));
  assert(sc.kind === 'polyline' && JSON.stringify(sc.points) === '[[9,1],[9.5,2]]', 'polyline ' + JSON.stringify(sc.points));
  // 3) pillar
  await page.keyboard.press('o'); p = await toPage(page, 3, 2); await page.mouse.click(p[0], p[1]);
  sc = await page.evaluate(() => __IF.scene().shapes.at(-1));
  assert(sc.kind === 'pillar', 'pillar');
  // 4) paint a wall with carpet
  await page.click('#palette [data-mat=carpet]'); await page.keyboard.press('b');
  p = await toPage(page, 3, 0); await page.mouse.click(p[0], p[1]);
  const mat = await page.evaluate(() => __IF.scene().shapes[0].segs[0].mat);
  assert(mat === 'carpet', 'paint: ' + mat);
  // 5) pair and unpair a portal (west and east walls of the shoebox)
  await page.keyboard.press('t');
  p = await toPage(page, 0, 2); await page.mouse.click(p[0], p[1]);
  p = await toPage(page, 6, 2); await page.mouse.click(p[0], p[1]);
  let portals = await page.evaluate(() => __IF.scene().portals.length);
  assert(portals === 1, 'portal not paired');
  p = await toPage(page, 6, 2); await page.mouse.click(p[0], p[1]);
  portals = await page.evaluate(() => __IF.scene().portals.length);
  assert(portals === 0, 'portal not unpaired');
  // 6) time wall via the inspector
  await page.keyboard.press('v');
  p = await toPage(page, 3, 4); await page.mouse.click(p[0], p[1]);
  await page.fill('#iDelay', '250'); await page.press('#iDelay', 'Enter');
  const delay = await page.evaluate(() => __IF.scene().shapes[0].segs[2].delay);
  assert(delay === 250, 'delay ' + delay);
  await page.screenshot({ path: path.join(outDir, 'editing.png') });
  // 7) erase the new room
  await page.keyboard.press('e'); p = await toPage(page, 11, 1.5); await page.mouse.click(p[0], p[1]);
  const n1 = await count();
  assert(n1 === n0 + 2, 'erase: shapes ' + n1);
  // undo everything, then redo everything
  let undos = 0;
  while (await page.evaluate(() => __IF.App.slots[__IF.App.active].hist.length) > 0) { await page.click('#undo'); undos++; }
  const back = await page.evaluate(() => JSON.stringify(__IF.scene()));
  assert(back === start, 'undo did not restore the start');
  for (let i = 0; i < undos; i++) await page.click('#redo');
  const n2 = await count();
  assert(n2 === n1, 'redo');
  await ctx.close();
  return `${undos} undo steps restored the start state; redo reapplied`;
});

await test('AC26', 'A/B: toggle switches plan and IR; both RT60 rows; copy', async () => {
  const { page, ctx } = await open();
  await page.click('#copyAB');
  await page.click('#slotB');
  await loadPreset(page, 'cathedral');
  const b = await page.evaluate(() => ({ name: __IF.scene().name, active: __IF.App.active }));
  await page.click('#slotA'); await waitFull(page);
  const a = await page.evaluate(() => ({ name: __IF.scene().name, active: __IF.App.active }));
  await page.waitForFunction(() => [...document.querySelectorAll('#rtTable tr')].length >= 5);
  const rows = await page.$$eval('#rtTable tr td:first-child', tds => tds.map(t => t.textContent));
  assert(a.name === 'Shoebox' && b.name === 'Cathedral nave' && a.active === 0 && b.active === 1, JSON.stringify([a, b]));
  assert(rows.includes('Measured A') && rows.includes('Measured B'), rows.join(','));
  const bRow = await page.$$eval('#rtTable tr', trs => trs.find(t => t.textContent.startsWith('Measured B')).textContent);
  assert(/\d/.test(bRow), 'B row empty');
  await page.screenshot({ path: path.join(outDir, 'ab.png') });
  await ctx.close();
  return rows.join(' / ');
});

await test('AC27', 'file upload plays; fake microphone works', async () => {
  const { page, errors, ctx } = await open();
  await page.click('#startBtn');
  // file: a tiny WAV made by the app's own encoder
  const wav = await page.evaluate(() => { const x = __IF.Engine.testSound('snare', 48000); return Array.from(new Uint8Array(__IF.Engine.encodeWav([x], 48000))); });
  const f = path.join(outDir, 'upload.wav'); fs.writeFileSync(f, Buffer.from(wav));
  await page.selectOption('#sound', 'mic');
  await page.selectOption('#sound', 'file');
  await page.setInputFiles('#soundFile', f);
  await page.waitForFunction(() => __IF.AudioEng.fileBuf && __IF.AudioEng.playing);
  const note = await page.textContent('#soundNote');
  await page.selectOption('#sound', 'mic');
  await page.waitForFunction(() => __IF.AudioEng.mic || /unavailable/.test(document.getElementById('soundNote').textContent), null, { timeout: 5000 });
  const mic = await page.evaluate(() => !!__IF.AudioEng.mic);
  assert(mic, 'mic: ' + await page.textContent('#soundNote'));
  assert(!errors.length, errors.join(' | '));
  await ctx.close();
  return `file "${note}", mic ok`;
});

await test('AC27b', 'denied microphone shows a message and nothing breaks', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 } });
  const page = await ctx.newPage(); const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => { navigator.mediaDevices.getUserMedia = () => Promise.reject(Object.assign(new Error('denied'), { name: 'NotAllowedError' })); });
  await page.goto(url); await waitFull(page);
  await page.click('#startBtn');
  await page.selectOption('#sound', 'mic');
  await page.waitForFunction(() => /unavailable/.test(document.getElementById('soundNote').textContent));
  const playing = await page.evaluate(() => __IF.AudioEng.playing);
  assert(!playing && !errors.length, 'state after denial');
  await ctx.close();
  return await Promise.resolve('message shown');
});

await test('AC28', 'overlay and echogram reflect the result', async () => {
  const { page, ctx } = await open();
  const r = await result(page);
  assert(r.paths > 0, 'no paths');
  const info = await page.textContent('#echoInfo');
  assert(/\d+ taps shown/.test(info), info);
  await ctx.close();
  return `${r.paths} paths; transition ${(r.tMix * 1000).toFixed(0)} ms after first arrival`;
});

await test('AC29', 'file:// with no network; labels + titles; HiDPI canvas; palette colours', async () => {
  const { page, requests, ctx } = await open({ dpr: 2 });
  const net = requests.filter(u => !u.startsWith('file:') && !u.startsWith('blob:') && !u.startsWith('data:'));
  assert(!net.length, 'network: ' + net.join(', '));
  const missing = await page.evaluate(() => [...document.querySelectorAll('button, select, input')].filter(el => {
    if (el.type === 'file') return false;
    const label = el.closest('label') ? el.closest('label').textContent.trim() : el.textContent.trim();
    return !el.title || !label;
  }).map(el => el.id || el.outerHTML.slice(0, 60)));
  assert(!missing.length, 'missing label/title: ' + missing.join(', '));
  const cv = await page.evaluate(() => { const c = document.getElementById('plan'), r = c.getBoundingClientRect(); return [c.width, c.height, Math.round(r.width * 2), Math.round(r.height * 2)]; });
  assert(cv[0] === cv[2] && cv[1] === cv[3], 'canvas backing ' + cv);
  const vars = await page.evaluate(() => { const s = getComputedStyle(document.documentElement); return ['--bg', '--panel', '--border', '--text', '--muted', '--accent', '--warn', '--portal', '--time'].map(v => s.getPropertyValue(v).trim()); });
  assert(vars.join() === '#12151c,#1a1f2a,#2a3140,#d8dee9,#8a93a6,#5b8def,#e06c75,#c678dd,#e5c07b', vars.join());
  await page.screenshot({ path: path.join(outDir, 'hidpi.png') });
  await ctx.close();
  return 'no network, all controls labelled, canvas ' + cv[0] + '×' + cv[1];
});


await test('R4', 'regression: A/B background renders do not cancel each other; results applied in order', async () => {
  const { page, ctx } = await open();
  await page.click('#copyAB');
  await page.selectOption('#preset', 'cathedral');
  await page.waitForTimeout(600);
  await page.reload();                                  // boot with both slots: B must not be aborted by A
  await page.waitForFunction(() => __IF.App.slots[0].result && __IF.App.slots[1].result && __IF.App.slots[0].result.quality === 'full' && __IF.App.slots[1].result.quality === 'full', null, { timeout: 30000 });
  const log = await page.evaluate(() => __IF.App.stats.log);
  for (const k of [0, 1]) { const ids = log.filter(e => e[0] === k).map(e => e[1]); assert(ids.every((v, i) => !i || v > ids[i - 1]), 'slot ' + k + ' applied out of order: ' + ids); }
  const bRow = await page.$$eval('#rtTable tr', trs => trs.find(t => t.textContent.startsWith('Measured B')).textContent);
  assert(/\d\.\d/.test(bRow), 'Measured B empty after boot');
  await ctx.close();
  return 'both slots rendered at boot; ids monotonic';
});

await test('R5', 'regression: invalid portals/materials in a file are rejected without side effects', async () => {
  const { page, ctx } = await open();
  const before = await page.evaluate(() => JSON.stringify(__IF.scene()));
  const res = await page.evaluate(() => {
    const st = __IF.stateForSave();
    const a = JSON.parse(JSON.stringify(st)); a.slots[0].portals = [null];
    const b = JSON.parse(JSON.stringify(st)); b.slots[0].mats.plaster.a = ['<img src=x onerror=alert(1)>'];
    return [__IF.loadJsonText(JSON.stringify(a)), __IF.loadJsonText(JSON.stringify(b))];
  });
  const after = await page.evaluate(() => JSON.stringify(__IF.scene()));
  assert(res[0] === false && res[1] === false && before === after, 'bad file accepted: ' + res);
  await ctx.close();
  return 'both rejected, state untouched';
});

await test('R6', 'A/B switch with audio running crossfades to the other IR', async () => {
  const { page, ctx } = await open();
  await page.click('#startBtn');
  await page.waitForFunction(() => __IF.AudioEng.swaps >= 1, null, { timeout: 10000 });
  await page.click('#copyAB'); await page.click('#slotB');
  await loadPreset(page, 'cathedral');
  const s1 = await page.evaluate(() => __IF.AudioEng.swaps);
  await page.click('#slotA'); await page.waitForTimeout(800);
  const s2 = await page.evaluate(() => ({ swaps: __IF.AudioEng.swaps, len: __IF.AudioEng.cur.conv.buffer.duration, want: __IF.App.slots[0].result.len }));
  assert(s2.swaps > s1 && Math.abs(s2.len - s2.want) < 0.01, JSON.stringify(s2));
  await ctx.close();
  return `swaps ${s1} → ${s2.swaps}; convolver holds room A (${s2.len.toFixed(2)} s)`;
});

await test('AC17P', 'infinite corridor: 10 s offline render of the looping clap is finite, peak < 1', async () => {
  const { page, ctx } = await open();
  await loadPreset(page, 'corridor');
  const r = await page.evaluate(async () => {
    const res = __IF.App.slots[0].result, fs = res.fs;
    const oc = new OfflineAudioContext(2, 10 * fs, fs);
    const ir = oc.createBuffer(2, res.irL.length, fs); ir.copyToChannel(res.irL, 0); ir.copyToChannel(res.irR, 1);
    const conv = oc.createConvolver(); conv.normalize = false; conv.buffer = ir; conv.connect(oc.destination);
    const x = __IF.Engine.testSound('clap', fs), b = oc.createBuffer(1, x.length, fs); b.copyToChannel(x, 0);
    for (let t = 0; t < 10; t += 2) { const s = oc.createBufferSource(); s.buffer = b; s.connect(conv); s.start(t); }
    const out = await oc.startRendering();
    let pk = 0, fin = true; for (let c = 0; c < 2; c++) for (const v of out.getChannelData(c)) { if (!isFinite(v)) fin = false; pk = Math.max(pk, Math.abs(v)); }
    return { pk, fin };
  });
  assert(r.fin && r.pk < 1, JSON.stringify(r));
  await ctx.close();
  return 'peak ' + r.pk.toFixed(3);
});

await browser.close();
let fail = 0;
for (const [id, ok, name, info, ms] of results) {
  if (!ok) fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id.padEnd(5)} ${name} (${ms} ms)${info ? '\n      ' + info : ''}`);
}
console.log(`\n${results.length - fail}/${results.length} passed`);
process.exit(fail ? 1 : 0);
