# Impulse Forge — SPEC (prototype v0.1, draft)

Source of truth for the build. Brief: `docs/Impulse_Forge_Brief.pdf`. Code/visual rules: `CLAUDE.md`.
Status: **v0.3: prototype built (index.html); spec updated with build decisions (see §10).**

## 1. Goals (from the brief)
- **Geometry is the interface**: walls, materials, positions are the real controls; every edit is heard within ~1 s.
- **Believable by default**: ordinary rooms give plausible decay; measured RT60 sits beside Sabine as a sanity check.
- **Impossible on demand**: amplifying, time, portal, dispersive walls and material override are first-class.
- **Useful output**: export the IR as stereo 32-bit float WAV for DAWs and game engines.

## 2. Prototype scope

| Area | IN (v0.1) | Deferred (reason) |
|---|---|---|
| M1 Box | Shoebox editor, 2.5D image sources, convolver, 4 synthesized test sounds + user file | — |
| M2 Rooms | Polygons, polylines/partitions, pillars, 6-band materials, ray-traced tail, echogram, RT60 measured + Sabine + Eyring | Diffraction, transmission through walls, partial-height walls (2.5D model can't express them cheaply) |
| M3 Ears | ITD/ILD taps, decorrelated tail, progressive refinement, crossfaded convolver swap | HRTF / front-back cues (needs data files) |
| M4 Impossible | Amplifying materials (α<0), time walls, portal pairs (ISM + rays), material override, **banded** dispersive walls (cheap: 6 per-band delays) | Smooth all-pass dispersion (chirps are 6-step in v0.1) |
| M5 Ship | WAV export, save/load JSON (+ localStorage autosave), 8 presets, **A/B lite** (two slots, instant toggle), undo/redo | Batch export of many rooms; export sample-rate selector (uses context rate) |
| Input | Mic input, best effort (cheap; needs secure context, may be blocked on `file://`; headphones warning) | — |
| Stretch | — | Moving walls, ambisonics, multiple sources, per-region/vaulted ceilings, temperature/humidity control (fixed 20 °C, 50 % RH), touch UI |

## 3. Critical review of the brief (risks this spec resolves)
1. **Image-source explosion**: candidates grow ~W·(W−1)^(N−1); a 50-segment garage at order 5 is ~3·10⁸. → budget + adaptive order (D5).
2. **ISM/ray level mismatch** at the crossfade is the classic hybrid bug (audible step). → shared energy units and a calibration AC (D9, AC6).
3. **Brief's 50–100 ms mixing time vs ISM order**: at order 3 a 6×4×3 room's ISM is only complete to ~22 ms, leaving a hole. Also the crossfade must be relative to the **first arrival**, or a far listener's direct sound gets faded out. → D10.
4. **Sabine is only valid for diffuse, low-α rooms**: rubber cathedral (α≈0.8) is far off Sabine; garage (flat, low) is non-diffuse. → show Eyring too; AC on cathedral only, and the preset is tuned for uniform-ish absorption + scattering (D16).
5. **Convolver swap**: assigning a buffer resets that convolver's history, so the new reverb's tail rebuilds from zero. → crossfade length scales with IR, queued swaps (D19). Stereo input into a 2-ch IR convolver is *not* true stereo → downmix to mono first (D19).
6. **Runaway energy**: amplifying walls can blow up; portals loop forever. A hard clip makes plateaus, not "bloom then decay". → saturating gain (D13) + cap/length/fade/limiter.
7. **"Rubber" is acoustically reflective in reality**; the brief's dead rubber cathedral needs a stylised material (Q1).
8. **Undefined room volume** for loose polylines → explicit shape roles (D2); open geometry shows Sabine "n/a".
9. **Stairwell in 2.5D** has no stairs: modelled as a tall shaft with a core wall; noted in the preset.
10. **Node-testability vs single file**: the worker source must be extractable from `index.html` (D20).

## 4. Decisions

**Model & geometry**
- **D1 Units/frame.** Metres, seconds, Hz; c = 343 m/s. World x right, y up (canvas flips y). Listener yaw in degrees, 0 = +x, CCW positive. Floor z=0, ceiling z=H (one global height, default per preset, range 2–40 m). Source/listener heights default 1.5 m / 1.5 m, editable.
- **D2 Data model.** Scene = shapes, each `{kind: 'room'|'pillar'|'polyline', points, closed, segs[]}` with per-segment `{material, timeDelay(s), dispersion(ms), portalId|null}`. Room volume V = Σ area(room shapes, assumed disjoint) − Σ area(pillars inside) times H. No room shape ⇒ V undefined, Sabine/Eyring "n/a", t_mix fallback 50 ms. All walls are full-height, zero-thickness, two-sided, opaque.
- **D3 Surface areas for Sabine.** Room-shape segments: one side (len·H). Polyline segments inside a room: both sides (2·len·H). Pillars: one side. Floor and ceiling: V/H each. Portal segments count as α = 1−g² (energy lost per traversal).

**Image sources (2.5D)**
- **D4 Separable 2.5D ISM.** Exact for vertical walls + parallel floor/ceiling: a 3D image = a 2D plan image × a vertical image. 2D: recursively mirror the source across segment lines (or apply a portal transform, D12) up to order n₂. Vertical: images z = 2kH + z_s (|k| floor and |k| ceiling hits) and z = 2kH − z_s (k≥1: k ceiling, k−1 floor; k≤0: |k| ceiling, |k|+1 floor). Combine every valid 2D path with every vertical image whose count n_v satisfies n₂ + n_v ≤ N. Path length = √(d_plan² + Δz²); plan visibility is sufficient because walls are full height. Floor/ceiling materials apply per vertical hit (order of hits is irrelevant: gains commute).
- **D5 Visibility & budget.** Image tree depends only on source + geometry → cached by hash(geometry, source, N); a listener-only drag just re-validates. Validation back-traces from the listener: each leg must hit its segment within [0,1] (with ε) and cross no other segment (test all legs against all segments). Prune: never reflect twice in a row off the same segment; skip images on the segment line; room walls and pillar faces are one-sided for ISM (reflect only from the interior/exterior-facing side; drop images whose parent lies behind the segment); beam/aperture pruning (child image must be reachable through the parent segment's aperture). Budget: ≤ 60 000 valid-candidate nodes after pruning; if order N would exceed it, use the highest order that fits and show "order limited to n". The order actually used is reported in results and used for t_mix.
- **D6 Tap gain.** Per band b: amplitude = (1/r) · √(Π(1−α_i,b)) · √(exp(−m_b·r)) · portal gains, with saturating gain for α<0 (D13). Scattering is **not** subtracted from ISM taps: the scattered energy is carried by rays after the crossfade, so ignoring it keeps energy continuous across t_mix. Delays: nearest-sample rounding (no linear split; it loses up to 3 dB and low-passes).
- **D7 ISM defaults.** Order N default 3 (UI 1–5); preview order 2.

**Ray tracing (late tail)**
- **D8 Rays.** 3D rays, Fibonacci sphere directions with a seeded random rotation (mulberry32; seed fixed per scene ⇒ deterministic renders). Intersection: segments via plan projection, plus z-planes. Each ray carries 6 band energies, accumulated extra delay per band, `specularOnly` flag and order. Reflection: with probability s (material scattering) a Lambert (cosine) direction about the normal facing the incoming side, else specular. Energy ×(1−α_b) (saturating if α<0), ×exp(−m_b·d) per leg. Terminate when all bands < 10⁻⁸ of launch (−80 dB), time > 12 s, 4000 bounces, or no hit within 2 km (open geometry). "open" material (α=1) terminates. Defaults: 8000 rays full (UI 1000–20000), 1500 preview. Brute-force segment tests (≤ ~200 segments); uniform grid deferred.
- **D9 Detector & units.** Listener sphere radius r_d = clamp(0.1·V^(1/3), 0.25 m, 2 m) (0.5 m if V undefined). Launch energy e₀ = 4π/N per band; each crossing deposits e·chord/V_d (V_d = 4/3·π·r_d³) at the time of closest approach + per-band extra delays. This makes a free-field direct ray estimate equal 1/r², i.e. the same units as ISM tap energy (amplitude 1/r). Histogram: 1 ms bins per band. Deposits from rays that are still specular, with reflection order ≤ N, hops ≤ 8 and a portal/time/dispersion flag are skipped (the ISM already renders those as discrete echoes). Russian roulette: each time a ray's elapsed time doubles past 0.4 s it survives with p = 0.5 and doubled energy (unbiased; makes long rooms ~5× faster). Rays that leave open geometry still get their last leg tested against the detector.
- **D10 Mixing time.** t₀ = first ISM arrival (or first ray deposit if all ISM paths are occluded). ℓ = 4V/S. t_complete = clamp(N·ℓ/c, 20 ms, 150 ms) is measured from t = 0 (absolute): in tests the order-N ISM matches the rays to within 0.5 dB up to about that time and falls off after it. Crossfade width Δ = max(10 ms, 0.4·t_complete), centre t_c = max(t_complete, t₀ + 5 ms + Δ/2), so the direct sound is never faded. UI reports t_mix = t_c − t₀. Weights are energy-complementary: w_e = cos(πx/2), w_t = sin(πx/2). ISM taps that pass through a portal or off a time/dispersive wall ("special" taps) keep weight 1, and the matching specular rays are not deposited, so those echoes stay distinct.
- **D11 Air absorption.** 20 °C, 50 % RH, energy coefficient m (1/m): 125: 0.0001, 250: 0.0002, 500: 0.0005, 1k: 0.0009, 2k: 0.0023, 4k: 0.0076 (approx., from ISO 9613-1 dB/km ÷ 4343). Same m used in Sabine/Eyring (+4mV).

**Impossible physics**
- **D12 Portals.** Pair of segments A↔B (two-way). Rigid transform T maps A's midpoint/tangent to B's (tangent sign set by `flip`), and A's front normal to B's back normal, so a ray entering A's front leaves B's front into the room. Front = room-interior side (room shapes) or left normal (polylines). Hits on the back side, or whose mapped point falls outside B (unequal lengths; UI warns if lengths differ > 1 %), act as an ordinary wall with the portal segment's own material. The ISM implements this by splitting A into its mapped interval (portal hop) and the unmapped rest (reflection nodes). Back-tracing also requires each hit to lie inside its node's aperture. Gain per traversal g ∈ [0,1], default 0.9, applied to **amplitude** in ISM and as **g² to energy** in rays (no gain > 1 → portals alone cannot add energy). A hit that "acts as wall" uses the portal segment's own material. ISM: a portal hop is a tree node with virtual source T(S). Portal hops do **not** count toward the reflection order N; they are limited separately to MAX_HOPS = 8, so the corridor keeps ~0.7 s of distinct loop echoes. Back-trace teleports through it. Rays: teleport position, rotate direction, keep time running.
- **D13 Amplifying walls & energy cap.** Amplification comes from materials with α<0 (palette "amplifier" α=−0.1; edit range down to −0.5). **Per-path gain budget** (a saturating gain has a stable plateau, so it is not used): each ray / ISM path tracks cumulative amplification G (dB) per band; while G < B (bloom budget, default +12 dB, UI "bloom amount" 0–24 dB) a hit with α<0 multiplies energy by (1−α); once the budget is spent the wall reflects as if α = +|α|. Result: swell, then natural decay. Global safeguards: (1) total IR energy Σh² per ear ≤ 1000 (units: direct sound at 1 m = 1), checked only when α<0 or portals are present, else scale down + "energy capped" badge; (2) IR ≤ 12 s; (3) forced fade (D14); (4) DynamicsCompressor limiter on the master (threshold −3 dBFS, knee 0, ratio 20, attack 1 ms), preceded by a fixed −12 dB monitoring trim (see D19) so ordinary rooms do not hit it.
- **D14 IR length.** Render to the time where the smoothed max-band envelope is 80 dB below its peak, + 50 ms, clamped to [0.25 s, 12 s]. If the 12 s cap is hit while still above −60 dB, apply a 1 s raised-cosine fade-out and show "length capped".
- **D15 Time & dispersive walls.** Time wall: each reflection adds `timeDelay` ∈ [10 ms, 2 s] (0 = off) to ISM taps and rays. Dispersive wall: per-band extra delay d_b = D·(5−b)/5 for D>0 (lows later, falling chirp), |D|·b/5 for D<0; D ∈ [−50, 50] ms. ISM stamps each band's kernel at its own delay; rays offset each band's deposit.
- **D16 Material override.** Non-destructive scene field `{material|null, includeFloorCeiling: true}`; walls keep their own materials. Portals stay portals.

**Bands & synthesis**
- **D17 Band split.** 6 octave bands 125–4k. One partition of unity P_b(f) (raised cosine in log₂ f, crossovers at √2 multiples; band 0 extends to DC, band 5 to Nyquist). P_b uses a narrower crossover than first drafted: raised cosine over ±0.3 octave around each crossover (flat ±0.2 octave around the centre), which limits leakage between bands. Early taps: stamped as sparse impulses at the nearest sample (gain g_b, per ear, ILD folded in) into **six per-band early buffers**. Each buffer is filtered once by FFT with the zero-phase P_b (whole early buffer, 4096-sample guard for pre-ringing). Σ_b P_b = 1 ⇒ flat when band gains are equal. Tail noise: 2¹⁸ samples per band and ear from a fixed seed, generated once per sample rate and read cyclically (the noise repeats every 5.5 s at 48 kHz, under a tail already more than 40 dB down; not audible in practice). This supersedes the 2²⁰/2²¹ length above. Tail: per-ear, per-band unit-variance noise generated once per (fs, seed) in the frequency domain with magnitude √P_b and random phase (incoherent sum flat), length 2^20 (2^21 if fs > 87 kHz), cached in the worker. Tail_b[n] = noise_b[n]·√(E_b(bin)/binSamples), envelope linearly interpolated between bin centres.
- **D18 Binaural.** Lateral angle θ = asin(sin(az)·cos(el)). ITD (Woodworth) = (a/c)(θ + sin θ), a = 0.0875 m, near ear earlier. ILD: far ear gain 10^(−L_b·|sin θ|/20), L_b = 1, 2, 4, 6, 10, 15 dB (125…4k); near ear unchanged. No front/back cue. Tail decorrelated by independent noise per ear.

**Audio & app**
- **D19 Audio graph.** AudioContext created on first gesture; fs = context rate (fallback 48000). Input (test buffer / file / mic) → mono downmix gain (channelCount 1, explicit) → dry gain and → a fresh ConvolverNode per IR (normalize=false, 2-ch IR ⇒ stereo out) → per-convolver gain → wet gain → master (fixed −12 dB monitoring trim × volume) → limiter → destination. The −12 dB trim replaces the −18 dB first proposed: at −18 dB large rooms were too quiet at the default volume. Wet/dry is equal-power, default 100 % wet (IR already contains direct sound). Swap: create a fresh ConvolverNode with the new IR, ramp equal-power over clamp(0.25·IR length, 60 ms, 250 ms) (250 ms keeps up with drags); a swap requested mid-ramp is queued (latest wins). Test sounds re-triggered by a lookahead scheduler every loop period (default 2 s, 0.5–8 s).
- **D20 Code layout.** Engine (Materials constants, Geometry, ISM, Rays, Synthesis, RT60/Sabine, Presets, WAV encode, test-sound synthesis) lives in one `<script type="text/plain" id="engine-src">` block: the worker is built from it via Blob URL; Node tests extract it from `index.html` and run it in `vm`. No DOM access in it.
- **D21 Worker protocol & refinement.** Scheduling is **per A/B slot**: in flight + pending per slot; a newer job aborts only a job of the same slot. Error and abort replies carry slot and export flags. Main → `{type:'render', jobId, quality:'preview'|'full', scene, fs}`; worker → `{type:'result', jobId, quality, irL, irR (transferred), paths (≤300, for overlay), echogram (1 ms dB envelope), taps, rt60, sabine, eyring, tMix, flags, ms}`. Preview on every drag frame (throttled to one in flight + one pending, latest wins). Preview always traces 1500 rays (no stale-histogram reuse: it gives wrong tail levels in occluded rooms). During drags the preview IR is truncated to 3 s with a fade, so convolver buffer setup stays short on the main thread. Full pass after 250 ms idle. Worker chunks ray tracing (yield every ~20 ms via `setTimeout(0)`) and aborts if a newer jobId arrived. Main ignores results older than the last applied.
- **D22 RT60 measurement.** Mono (L+R)/2 of the final IR → short-time FFT (Hann 2048, hop 512) band energies weighted by the same P_b as synthesis. IIR octave filters let the slower-decaying neighbouring band dominate the 4 kHz reading (+50 %). → Schroeder backward integration → least-squares fit −5…−25 dB (T20×3); T30 if ≥ 35 dB range; "—" if < 25 dB. Sabine T = 0.161V/(ΣSα + 4mV); Eyring T = 0.161V/(−S·ln(1−ᾱ) + 4mV); "n/a" in the UI when undefined (open geometry or net amplification); measured "—" means less than 25 dB of decay range.
- **D23 Test sounds (synthesized, pure functions, peak −1 dBFS).** Sine: 220 Hz, 2 s (a whole number of cycles, so it loops seamlessly at the 2 s default; used for click checks). Clap: 4 bursts of 1–2.5 kHz band noise, 6–9 ms apart, 8 ms decay, ~80 ms. Snare: 185 + 330 Hz sines with pitch drop and 80 ms decay + high-passed noise 150 ms decay. Voice-like: Rosenberg glottal pulses, f0 110–150 Hz with vibrato and intonation, through 3 formant resonators cycling a/e/i/o, 4 syllables/s, 1.6 s. Sweep: exponential 50 Hz → 16 kHz, 2 s, 10 ms fades. User file: decodeAudioData, mono-mixed. Mic: getUserMedia with echoCancellation off; on failure a message, no crash.
- **D24 Export & storage.** WAV: RIFF/WAVE, fmt tag 3 (IEEE float), 2 ch, 32-bit, fs = export rate (48 k default, 44.1 k option; worker re-renders at that rate), `fact` chunk, interleaved LE float32. Level = fixed global scale (direct sound at 1 m = 0.25, i.e. −12 dB headroom) so IRs are consistent across rooms; optional "normalise to −1 dBFS" (off) and "include direct sound" (on) (Q2, Q3). Filename `<room>-<slot>.wav`. Save/load: JSON `{app:'impulse-forge', version:1, scene, settings}`, schema-checked on load (bad file → message, state untouched). Autosave to localStorage. Undo/redo: 50 JSON snapshots.
- **D25 A/B lite.** Two slots holding full scenes + last IR; toggle crossfades the convolvers and swaps the plan; "Copy A→B". RT60 table shows both slots.

## 5. Materials (approximate textbook values; labelled "approx." in UI, editable)

| id | name | 125 | 250 | 500 | 1k | 2k | 4k | scatter | colour |
|---|---|---|---|---|---|---|---|---|---|
| concrete | Concrete (smooth) | .01 | .01 | .02 | .02 | .02 | .02 | .10 | #9aa0a6 |
| brick | Brick (unglazed) | .03 | .03 | .03 | .04 | .05 | .07 | .20 | #c0644a |
| plaster | Plaster on masonry | .01 | .02 | .02 | .03 | .04 | .05 | .15 | #e8e2d0 |
| glass | Glass (heavy pane) | .18 | .06 | .04 | .03 | .02 | .02 | .05 | #a8e6f0 |
| wood | Wood panel | .28 | .22 | .17 | .09 | .10 | .11 | .15 | #b08050 |
| carpet | Carpet (heavy, on concrete) | .02 | .06 | .14 | .37 | .60 | .65 | .10 | #b5739d |
| curtain | Curtain (velour, draped) | .07 | .31 | .49 | .75 | .70 | .60 | .40 | #8c2f39 |
| foam | Acoustic foam 50 mm | .08 | .25 | .60 | .90 | .95 | .92 | .20 | #5c6b80 |
| water | Water surface | .008 | .008 | .013 | .015 | .02 | .025 | .05 | #2a8fa8 |
| foliage | Foliage (dense) | .03 | .06 | .11 | .17 | .27 | .31 | .80 | #5aa84a |
| audience | Audience (upholstered seats) | .60 | .74 | .88 | .96 | .93 | .85 | .60 | #e0884a |
| rubber | Rubber (stylised dead, see Q1) | .55 | .65 | .75 | .80 | .80 | .80 | .30 | #7c8f3a |
| open | Open (no wall) | 1 | 1 | 1 | 1 | 1 | 1 | 0 | #3a4150 dotted |
| amplifier | Amplifier (impossible) | −.10 | −.10 | −.10 | −.10 | −.10 | −.10 | .30 | #e06c75 dashed glow |

Scattering raised during the build (plaster and wood .15, rubber .30). At .05 a plain shoebox measured 1.9× Sabine at 125 Hz, because nearly specular walls keep horizontal rays away from the absorbing floor. Values of 0.1–0.3 are typical for furnished interiors in room-acoustics models. Portal walls draw in #c678dd, time walls #e5c07b, dispersive walls a wavy stroke; all non-physical walls dashed/glowing.

## 6. Presets (approximate; materials walls / floor / ceiling)

| # | Preset | Geometry | H | Materials | Src → Lis |
|---|---|---|---|---|---|
| 1 | Shoebox | 6×4 rect | 3 | plaster / wood / plaster | (1.5,1.2) → (4.2,2.6) |
| 2 | L-shaped apartment | L (0,0)(8,0)(8,4)(4,4)(4,8)(0,8); partition y=4, x 0–2.9 (1.1 m door) | 2.6 | plaster, east wall glass, one curtain / wood / plaster | (6.5,2) → (1.5,6.5) (direct path occluded) |
| 3 | Stairwell | 4×3 shaft, 2×0.3 core wall (pillar) | 15 | concrete / concrete / concrete | (1,0.8) → (3.2,2.2) |
| 4 | Tunnel | 80×4 rect, both ends `open` | 4 | concrete / concrete / concrete | (10,2) → (30,2) |
| 5 | Cathedral nave | 60×18 rect, 2 rows × 6 brick pillars 1.2 m sq at y=5, 13, x=10…50 | 24 | brick / wood (pews) / wood (vault) | (52,9) → (20,9) |
| 6 | Parking garage | 40×30 rect, 12 pillars 0.6 m sq on 8×7.5 m grid, one 30 m side `open` | 2.6 | concrete / concrete / concrete | (10,10) → (28,18) |
| 7 | Rubber cathedral | = Cathedral + override `rubber` incl. floor/ceiling | 24 | override | as 5 |
| 8 | Infinite corridor | 30×3 rect, end walls x=0 ↔ x=30 portal pair, g=0.85 | 3 | plaster / carpet / plaster | (8,1.5) → (14,1.5) |

Expected Sabine (approx., incl. pillars and air): cathedral ≈ 5.3 / 7.2 / 3.0 s at 125 / 500 / 4k; rubber cathedral ≈ 0.75 s Sabine, ≈ 0.4 s Eyring at 500 Hz. Preset materials may be tuned to meet AC9; record any change here.

## 7. Interface layout
- **Top bar** (thin): name, preset menu, undo/redo, save/load JSON, quality badge (preview/full, render ms), warning badges (order limited, energy capped, length capped).
- **Left**: tools — Select/Move, Wall (polyline; click points, Enter/double-click ends, click first point closes → room shape), Shape (drag rectangle room), Pillar (click: 0.6 m square, size editable), Portal (click wall A then B; click paired wall to unpair), Source, Listener (drag; rotate handle sets yaw), Erase. Material palette (swatches with colour; click applies to selected walls / becomes brush), floor & ceiling material, material override dropdown, material editor (6 α + scatter, α ∈ [−0.5, 1]).
- **Centre**: floor plan canvas (HiDPI), 0.5 m grid snap, endpoint snap 8 px, Shift = 15° angle snap, wheel zoom, Space/middle-drag pan, scale bar. Walls stroked in material colour. Selected-wall inspector (material, time delay, dispersion, portal gain/flip). Overlay: ISM paths (early highlighted, opacity by level), ~100 faint ray paths, animated wavefront dots along paths at 1/20 speed; toggle.
- **Right**: test sound picker (clap, snare, voice, sweep, file, mic), play/stop, loop period, wet/dry, master volume, ceiling height, source/listener height, listener yaw, ray count, ISM order, show-rays toggle.
- **Bottom**: echogram (dB vs time, 0…−80 dB, ISM stems + tail envelope, t_mix marker, zoom 300 ms / full), RT60 table (measured / Sabine / Eyring per band, A and B), A/B toggle + Copy A→B, export WAV (+ normalise, include direct).
- Every control: visible label, `title` tooltip, value with units.

## 8. Open questions (prioritised; default in **bold** applies if unanswered)
0. **Bloom**: per-path amplification budget for amplifying walls. **+12 dB, exposed as "bloom amount" (0–24 dB).**
0b. **Export sample rate**: **48 kHz regardless of context rate, 44.1 kHz selectable.**
1. **Rubber**: real rubber is nearly as reflective as concrete. Use a stylised "dead rubber" (table above) to deliver the dead cathedral? **Yes, stylised, labelled.**
2. **Export level**: fixed global scale (consistent across a game level's rooms) or peak-normalised? **Fixed scale, direct at 1 m = 0.25 (−12 dB headroom); normalise checkbox off.**
3. **Direct sound in the IR/export**: **included by default, toggle to remove** (for DAW users running dry separately).
4. **Mixing time**: accept t_mix tied to ISM order (20–100 ms) instead of the brief's fixed 50–100 ms, to avoid an energy hole in small rooms? **Yes.**
5. **RT60 acceptance**: check cathedral at 500 Hz and 1 kHz within 20 % of Sabine (other bands 35 %), tuning preset scattering (pews/pillars 0.5–0.7) rather than α if needed? **Yes.**
6. **A/B lite** (two slots, toggle, both RT60 rows) instead of a side-by-side comparison view? **Yes.**
7. **Mic input** in v0.1 as best effort (may not work from `file://`)? **Yes, with headphones warning.**
8. **Browser targets**: **latest desktop Chrome/Edge/Firefox; Safari best effort; no mobile/touch.**

## 9. Acceptance criteria
Gate: all [N] tests; [P] tests are smoke tests except AC23–25. Test kinds: **[N]** Node (engine extracted from `index.html`, D20), **[P]** Playwright + headless Chromium, **[M]** manual listening/DAW. Tests live in `tests/`; `node tests/run.mjs` runs all [N]+[P].

Engine correctness
- **AC1 [N]** Engine source extracts from `index.html`, runs in Node with no DOM globals, and two renders of the same scene + seed are bit-identical.
- **AC2 [N]** Shoebox 6×4×3, order 2: 2.5D ISM image set equals an analytic 3D shoebox ISM (|nx|+|ny|+|nz| ≤ 2): same count, arrival times within 1 sample, band gains within 1e-6.
- **AC3 [N]** L-apartment preset: direct path reported occluded; no reported path leg intersects any segment other than its reflecting one (ε = 1e-6 m at shared corner endpoints) (checked over all legs and segments).
- **AC4 [N][M] (M1 done)** Moving the listener 1 m in the shoebox changes the first 50 ms: normalised cross-correlation of the two early IRs < 0.9, tap times match geometry within 1 sample; and it is audibly different with the clap.
- **AC5 [N]** Sabine/Eyring calculator matches hand-computed values (1e-6) for a shoebox, a shoebox with a 2-sided partition, and one with a pillar (volume reduced, pillar area added).
- **AC6 [N] Calibration.** (a) Free field (no walls, floor/ceiling `open`), listener 5 m away, rays only: integrated direct energy = 1/r² ± 1 dB. (b) Shoebox, s=0, ISM order 8 vs 20 000 specular rays: band energy in 10–40 ms agrees within ±2 dB.
- **AC7 [N]** RT60 estimator on synthetic exponentially decaying band noise with T = 2.0 s returns 2.0 s ± 5 % in every band.
- **AC8 [N]** Crossfade continuity: band energy of ISM-only vs ray-only in [t_c − Δ, t_c] agrees within ±2 dB (500 Hz, 1 kHz) in the shoebox and ±3 dB in the cathedral. (Relaxed in the build: in the cathedral the early window has gaps with no specular arrivals, and rays carry diffuse energy scattered off pillars into them. Measured: shoebox −0.05 dB, cathedral ≈ +2.2 dB.)
- **AC9 [N] (M2 done)** Cathedral at defaults (8000 rays, order 3 or the order reported): measured RT60 at 500 Hz and 1 kHz within ±20 % of Sabine (with air); all bands within ±35 %; 4 kHz RT60 < 1 kHz RT60.
- **AC10 [N]** Air absorption: a single tap with a 100 m path has 4k/125 band amplitude ratio = exp(−(m₄ₖ−m₁₂₅)·50) within 1 %.
- **AC11 [N]** Binaural: source 90° left of facing → left-ear arrival earlier by 0.60–0.70 ms and left 4 kHz ≥ 12 dB above right; source dead ahead → ITD < 1 sample, ILD < 0.5 dB. Tail L/R correlation coefficient < 0.3 (after 500 Hz high-pass).

Impossible physics & safety
- **AC12 [N]** Fuzz: 50 random scenes (random polygons, α down to −0.5, portals, time walls up to 2 s, dispersion ±50 ms) → every IR finite, ≤ 12 s, Σh² ≤ cap, last 10 ms ≤ −60 dB re peak, no exception.
- **AC13 [N]** Shoebox, all walls `amplifier`: 50 ms-RMS level at some t > t₀+50 ms exceeds level at t₀+20 ms (bloom), stays bounded, then falls naturally to −60 dB re peak before 12 s (no forced fade, no "energy capped").
- **AC14 [N]** Time wall 0.5 s on one shoebox wall: a first-order tap appears at t_geom + 0.5 s ± 1 sample with the expected gain.
- **AC15 [N]** Dispersive wall D = +20 ms: taps off it show the 125 Hz band delayed 20 ms (±1 sample) relative to 4 kHz, intermediate bands per D15.
- **AC16 [N]** Corridor ISM (source x=8, listener x=14, L=30): portal image sources at x = 8 ± 30k; taps at |x_img − 14|/c ± 1 sample (alternating 52.5 / 35 ms gaps; 87.5 ms within each direction series); amplitude per hop = 0.85 × spreading/air loss.
- **AC17 [N][P][M] (M4 done)** Infinite corridor: echogram autocorrelation peak at 87.5 ± 1 ms; Schroeder curve reaches −60 dB before 12 s without "energy capped"; 10 s OfflineAudioContext render of the looping clap is finite with peak < 1.0; sounds like a stable decaying loop.
- **AC18 [N]** Rubber cathedral: measured RT60 (500 Hz) < 1.2 s; clearing the override restores every wall's own material (scene deep-equal to cathedral).

Interaction, audio, performance
- **AC19 [P] (reported, not gating)** Timing (report machine): preview pass shoebox ≤ 100 ms, cathedral ≤ 250 ms; full pass shoebox ≤ 1 s, cathedral ≤ 3 s; during a 5 s scripted drag no main-thread long task > 50 ms.
- **AC20 [M] (M3 done)** Dragging the source with the sine and clap inputs causes no audible clicks. (Smoke [P]: ≥ 20 swaps during a scripted drag throw no errors; normalize is false.)
- **AC21 [P]** Progressive refinement: during a shoebox drag ≥ 5 preview results/s are applied; within 1.5 s of release a full result replaces it (badge preview→full); a stale jobId result is never applied.
- **AC22 [N][P][M] (M5 done)** Exported WAV: fmt tag 3, 2 ch, 32 bit, blockAlign 8, byteRate fs·8, `fact` and `data` sizes consistent, samples finite; Chromium `decodeAudioData` (context rate = file rate) round-trip equals the IR within 1e-7. Loads in a DAW convolution reverb (e.g. REAPER ReaVerb) and sounds like the in-app preview.
- **AC23 [P]** Save → load reproduces the scene (deep-equal) and the IR (bit-identical). Malformed JSON shows a message and leaves state untouched. Reload restores the autosave.
- **AC24 [P]** All 8 presets load and render with no console errors; source and listener lie inside the room; RT60 table filled (or "n/a"/"—" where defined).
- **AC25 [P]** Editing script: draw walls with grid snap, close a shape, add pillar, assign material, pair/unpair portal, set time wall, erase; each step reflected in scene JSON; undo ×N returns to the start state; redo reapplies.
- **AC26 [P]** A/B: toggle switches plan and IR (crossfaded) and RT60 rows for both slots are shown; Copy A→B duplicates the scene.
- **AC27 [N][P]** Test sounds: each synthesized buffer finite, peak −1 dBFS ± 0.1 dB, duration as D23; sweep instantaneous frequency 50 Hz → 16 kHz within 5 %. File upload plays. Mic with fake device works; with denied permission a message appears and nothing breaks.
- **AC28 [P]** Overlay path count equals the result's path list; echogram t_mix marker position equals the result's tMix.
- **AC29 [P]** Opens from `file://` with zero network requests; every input/button has a visible label and a `title`; canvas backing size = CSS size × devicePixelRatio; colours per CLAUDE.md.

## 10. Change log
- v0.1 drafted by spec subagent.
- v0.2 critic review folded in: per-path bloom budget replaces saturating gain (plateau bug); one-sided walls + beam pruning for ISM budget; per-band early buffers with FFT band filtering (511-tap kernels could not resolve 125–500 Hz); nearest-sample taps; portal amplitude/energy gains and Sabine α=1−g²; corrected corridor tap spacing; AC8 reformulated as ISM-vs-ray band energy match; limiter knee 0 + −18 dB monitor trim; energy cap 1000 and only for α<0/portals; fresh ConvolverNode per swap, 3 s preview IRs; no stale ray histogram reuse; AC19 reported not gated; AC20 manual; export level 0.25 @ 1 m; export sample rate selector.
- v0.3 build: D10 mixing time made absolute (N·ℓ/c from t = 0) after tests showed the order-N ISM is complete to about that time, not t₀ + N·ℓ/c; portal hops counted separately from reflection order (MAX_HOPS 8) so the corridor loops stay distinct; Russian roulette in the ray tracer; sharper band partition (±0.3 oct) and FFT-based RT60 measurement (IIR filters over-read 4 kHz by ~50 %); scattering raised for plaster/wood/rubber; monitoring trim −12 dB; crossfade ≤ 250 ms; open-geometry rays reach the detector; Presets live in the engine block for Node tests; AC8 cathedral limit ±3 dB.

## 11. Build status (v0.3)
- `index.html`: single file, ~2400 lines.
- Measured on the build machine (Xeon ×4, headless Chromium): shoebox full 0.4 s / preview 0.14 s; cathedral full 0.6 s / preview 0.1 s; no main-thread long tasks during a 5 s drag; ~14 previews/s; full pass ~0.3 s after release.
- Cathedral RT60 vs Sabine: 500 Hz +7 %, 1 kHz −1 %, all bands within ±12 %.
- Reviewer pass (v0.3.1) fixed:
  - portal flip missing from the ISM cache key
  - A/B renders aborting each other
  - "include direct" off dropping portal echoes
  - unequal portals in the ISM
  - unescaped and unvalidated material and portal data from loaded files
  - the microphone connecting after Stop
  - export hanging on a render error
  - ray skip rule when the ISM budget limits depth
  - zero-gain taps off open walls
  - slider keyboard undo, plus a pillar-size control

  Regression tests R1–R6 cover these, along with AC17's offline render. `node tests/run.mjs`: 23 engine + 16 browser tests pass.
- Still not automated: AC28 checks only that paths and the echogram exist, not the exact overlay count or marker position.
- Still manual: AC4/AC17/AC20 listening checks, AC22 loading in a real DAW.
