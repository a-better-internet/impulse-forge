# Impulse Forge — agent instructions

Browser instrument: draw a room, assign wall materials, place source and listener, hear (and export) the impulse response. Product brief: `docs/Impulse_Forge_Brief.pdf`.

**Before any work, read `SPEC.md`. After any change, update `SPEC.md`** (decisions, reasons, acceptance criteria, open questions). The spec is the source of truth; if the code and the spec disagree, fix one of them and say which.

## Workflow
- One builder while the app is a single file. Parallel agents only after the code is split into separate files, and only with the user's approval (use `isolation: worktree` for editing subagents).
- Run `node tests/run.mjs` (engine tests in Node + browser tests in headless Chromium) before reporting; screenshots land in `tests/out/` (git-ignored).
- After building, run the `reviewer` subagent (`.claude/agents/reviewer.md`), fix what it finds, then report what changed and what is still open.
- UI changes: take before/after screenshots with the pre-installed Playwright Chromium and show them.
- Do not enable agent teams without approval.

## Code rules
- Single file: `index.html` with inline CSS and JS. No build step, no external runtime dependencies, no CDN fetches; must work opened from `file://` and from a static host.
- The Web Worker is created from an inline source (Blob URL) so the single-file rule holds. The engine (materials, geometry, presets, ISM, rays, synthesis, RT60, WAV, test sounds) lives in `<script type="text/plain" id="engine-src">`; the main thread, the worker and `tests/engine.test.mjs` all evaluate that same block.
- Plain modern JavaScript (ES2020+), `"use strict"`, no frameworks. Group code in clearly commented sections: Materials, Geometry, Presets, Engine (worker), Audio, Renderer, UI, Export/Storage.
- Pure engine functions (geometry, image sources, ray tracing, RT60/Sabine) must not touch the DOM so they can run in the worker and in Node tests.
- Units: metres, seconds, Hz. Sample rate follows the `AudioContext` (fallback 48000).
- Never block the main thread with IR computation. Never let energy run away: global energy cap, 12 s max IR, forced fade-out.
- Audio: `ConvolverNode.normalize = false`; swap IRs by crossfading between two convolvers; no clicks.
- Keep functions small and named; comment the physics (what formula, why), not the obvious.

## Visual rules
- Dark instrument UI: background `#12151c`, panels `#1a1f2a`, borders `#2a3140`, text `#d8dee9`, muted `#8a93a6`, accent `#5b8def` (matches the brief), warning/impossible `#e06c75`, portal `#c678dd`, time wall `#e5c07b`.
- Layout per brief: tools + material palette left, floor plan centre, sound/quality controls right, echogram / RT60 / A-B / export bottom.
- Each material has a fixed, distinct colour used on walls and in the palette. Impossible walls use dashed or glowing strokes so they read as non-physical.
- Font: system UI stack; numbers in a monospace stack with tabular figures. 13px base, compact spacing (4/8/12 px).
- Every control has a visible label and a tooltip; values shown with units.
- Canvas drawing is crisp on HiDPI (scale by `devicePixelRatio`).
