# KOKORO: roadmap

Four milestones after this planning phase. Each ends with a short report: what works,
known issues, performance numbers from the `?debug` overlay, test results, and the
exact steps to try it on your tablet.

`DESIGN.md` describes the product, and `DECISIONS.md` explains the choices.

---

## Phase 0: plan (this step)

- [x] Put the attached model in git-ignored `private-models/`, then inspect it: PMX
      structure, bones, morphs, physics and the licence README.
- [x] Evaluate the loader options against the model itself, with source reading and a
      headless-Chromium spike.
- [x] Write `DESIGN.md`, `ROADMAP.md` and `DECISIONS.md`.
- [x] **Your review.** Approved; M1 started.

---

## How you'll test on your tablet (all milestones)

There are three channels (DESIGN §13). Which ones we use depends on one answer from
you: **should this project live in a GitHub repository?**

**A. GitHub Pages (recommended; full features including the mic).** Every milestone
is pushed, and a GitHub Actions workflow publishes it.

1. On the tablet, open `https://<your-github-name>.github.io/kokoro/` in Safari or
   Chrome.
2. Tap **Upload model**, choose the zip from Files or Downloads, and wait for the
   progress bar.
3. Optional, from M4: Share → *Add to Home Screen* for full-screen use.

**B. Private claude.ai artifact (zero setup; no mic).** I publish each build as an
artifact that only you can see. Open the link I send in the Claude app or a browser on
the tablet, then follow step 2 above. The mic is blocked by that sandbox, so mic tests
need channel A or C.

**C. Your own computer on the same Wi-Fi (for development).**

1. Clone the repo, then run `npm install` and `npm run dev:lan`.
2. The terminal prints an `https://192.168.x.x:5173` address. Open it on the tablet.
3. Accept the self-signed certificate warning. It is needed because browsers only
   allow the mic over HTTPS.

Your model is never part of any build or upload. You always load it in the browser.

---

## M1: Robust loading, rendering and camera

**Goal.** Any reasonable MMD zip turns into a correctly coloured character on screen
within seconds, and the camera feels good in the hand.

**Scope**

- [x] Project scaffold:
  - Vite 8, TypeScript strict, ESLint (typescript-eslint, strict), Vitest.
  - `npm run check` runs type-checking, lint and tests.
  - Exact-pinned `three@0.184.0` and `@yohawing/three-mmd-loader@0.9.1`.
- [x] Loading pipeline (DESIGN §5):
  - `archive.ts`: fflate async unzip, nested-zip unwrap, RAR/7z/encryption sniffing,
    junk filtering.
  - `filenameEncoding.ts`: archive-level UTF-8, Shift-JIS, GBK or CP437 detection,
    and NFC normalisation.
  - `vfs.ts` and `textureResolver.ts`: the lookup ladder (exact, root, basename with
    path similarity, extension swap, built-in toons, missing).
  - `modelHeader.ts`: PMX/PMD header reader for the model picker.
  - Loose-file and folder upload, plus drag-and-drop on desktop.
  - Model picker sheet when there are several `.pmx`/`.pmd` files.
  - Friendly error catalog and structured diagnostics.
  - Oversized-texture downscaling.
  - Real progress reporting and shader warm-up (`compileAsync`).
  - "Remember her on this device" (IndexedDB), so you don't re-upload on every visit.
- [x] `CharacterRig` v0: host rig bound, morph overrides wired, and name mapping for
      the core bones.
- [x] **Relaxed stance** (DESIGN §7.2), so she never greets you in a T-pose.
- [x] Stage v0:
  - Colour pipeline per DESIGN §6.1.
  - Interim warm lighting and a plain warm background. The studio comes in M4.
  - DPR cap, adaptive quality skeleton and the `?debug` overlay.
  - WebGL context-loss recovery.
- [x] Camera rig:
  - Auto-framing from bones.
  - One-finger orbit with inertia, only when the drag starts *off* the character
    (raycast).
  - Pinch zoom and two-finger vertical pan.
  - Double-tap on the background for an eased reset.
- [x] Minimal UI: empty-state card, upload button, progress, errors and picker.
      Functional and on-palette, but not yet polished.
- [x] Deploy channel working: GitHub Pages on every push to `main` (D-009), live at
      https://hafizh16.github.io/kokoro/.

**Tests**

- Filename encoding: Shift-JIS (no flag), UTF-8 with and without the flag, GBK,
  CP437, NFD, junk entries.
- Texture resolution: every rung of the ladder.
- PMX/PMD header reader.
- Bone name mapping, core set.
- E2E smoke test: the private model loads, there are no error toasts, and the colour
  samples are within tolerance.

**Done when**

- Your Aigis zip loads on the tablet in a few seconds, standing relaxed with correct
  colours and outlines.
- Orbit, zoom and reset feel smooth (no snapping), and the frame rate stays near 60.
- A synthetic zip with Shift-JIS names and wrong texture paths loads with all
  textures.
- RAR, encrypted-zip, motion-only and no-model uploads each show a clear message.
- A zip with two models shows the picker.

**Tablet checklist (M1)**

1. Upload the zip. She appears with the right colours.
2. Drag on the background: the camera orbits and coasts to a stop. Drag starting on
   her: nothing rotates.
3. Pinch in to her face, then double-tap the background: the camera eases home.
4. Reload the page: she comes back without re-uploading.
5. Rotate the tablet: the framing adapts.
6. Optional: if you have other MMD zips, especially ones with Japanese file names,
   try them and tell me what breaks.

---

## M2: Idle life, look-at and physics

**Goal.** She is clearly alive when you do nothing, and she watches you.

**Scope**

- [x] `motion/`: critically and under-damped springs that are frame-rate independent,
      easing curves, two-octave smooth noise and a seeded RNG.
- [x] Composer (`life/Life.ts`): layer contributions → host pose and morph weights (DESIGN §7.12).
      First, verify the coordinate conventions for arms, hips and eyes with visual
      tests.
- [x] Breathing, including head stabilisation and an emotional rate carry-over hook.
- [x] Weight-shift events, with leg IK keeping the feet planted, plus a noise sway
      between events.
- [x] Blinking: log-normal intervals, double blinks, blinks triggered by gaze shifts,
      and pair fallbacks.
- [x] Idle gaze: looking at the camera, micro-saccades, glances away, and a look
      around after inactivity.
- [x] Look-at: target filtering, saccades on large jumps, the eyes → head and neck →
      upper body split, head roll, soft limits, and a linger-then-return on release.
- [x] Gesture arbitration: she follows the finger, including during camera orbits.
      Hover gaze on desktop.
- [x] Physics: Bullet backend for models with dynamic bodies, and a *Physics* toggle.
- [x] Secondary-motion fallback for hair and ribbon chains on models without dynamic
      bodies, which includes your Aigis.
- [x] Complete name mapping (bones and morphs, with aliases and NFKC), and a
      first-pass "Model capabilities" card.

**Tests**

- Springs: the same result at 30, 60 and 120 Hz within tolerance, and no blow-up on
  large `dt`.
- Name mapping: full alias set, NFKC variants (`ＩＫ`, `ｳｨﾝｸ２右`), English field,
  structural fallbacks, missing channels.
- Blink scheduler: distribution statistics over 10,000 seeded draws, and double-blink
  rate.
- Look-at: the yaw split across eyes, head and body; clamps; continuity across target
  jumps.

**Done when**

- Left alone for two minutes:
  - she blinks irregularly, including doubles;
  - breathing is visible only if you look for it;
  - she shifts her weight every so often with planted feet;
  - her eyes make small saccades and occasional glances.
- Dragging a finger: her eyes get there first, the head follows, and big moves bring
  the shoulders. She never exceeds a natural angle.
- On release her gaze lingers, then drifts back to you.
- Her hair moves a little when she turns her head (fallback on Aigis; Bullet on models
  with physics).

**Tablet checklist (M2)**

1. Put the tablet down and watch her for a minute. Does anything look looped or
   mechanical?
2. Trace slow circles around her head, then flick your finger far left. The eyes
   should snap first and the head follow.
3. Hold your finger very high, then very low: the limits should feel soft.
4. Toggle *Physics* off and on while she turns.
5. Optional: if you have a model with real hair or skirt physics, try it too. Aigis
   has none, so I can't fully check Bullet behaviour on your device without one.

---

## M3: Tap reactions, expression panel and mic lip sync

**Goal.** She responds to you: touch and voice.

**Scope**

- [x] Hit-testing: skinned raycast → dominant bone → region (head, face, hand, body).
- [x] Reaction recipes:
  - pleased, surprised, shy, pout, and flustered (escalation);
  - fallbacks for missing morphs;
  - envelopes with impulse-driven head follow-through;
  - gaze overrides (for example, looking at her tapped hand).
- [x] Reaction selector (`life/reactions.ts`):
  - region weights and capability filtering;
  - no immediate repeat;
  - escalation with decay, debounce and interrupt.
- [x] Expression panel:
  - every morph, grouped by panel, with Japanese and English names and type tags;
  - tap to preview;
  - slider to pin, and *Clear all*;
  - search.
- [x] Mic mode:
  - permission flow and live indicator;
  - adaptive noise gate;
  - asymmetric openness smoothing;
  - vowel estimation via F1 and F2 proxies, with hysteresis and minimum hold;
  - ん closure and speech head nods;
  - auto-stop when the page is hidden;
  - a clear explanation where the mic is unavailable (for example, the artifact
    sandbox).
- [x] Composer rules for blink × smile-eyes, and speech × reaction mouth.

**Tests**

- Reaction selection: no repeats over 1,000 seeded taps, filtering, escalation and
  decay timeline, debounce and interrupt.
- Region classification on synthetic skeleton data.
- Lip sync: vowel estimator on synthetic formant spectra, gate hysteresis, no vowel
  flicker under noise.
- Gesture recogniser: tap, double-tap, drag and pinch from pointer streams.

**Done when**

- Tapping her head, face, hand and body gives distinct, tasteful reactions. The same
  one never plays twice in a row, and rapid taps escalate, then calm down.
- Every morph is listed and previewable.
- Talking makes her mouth move in rough sync, with plausible vowel shapes and no
  flicker. Silence closes the mouth cleanly.

**Tablet checklist (M3)**

1. Tap her head, cheek, hand and body, several times each.
2. Tap rapidly five times, then wait 10 seconds and tap again.
3. Long-press her (or tap *Face*). Tap にこり to preview it, then slide あ to about
   half. Close the panel: あ stays. Reopen it and tap *Clear all*.
4. Tap *Voice* and allow the microphone. Say "a, i, u, e, o" slowly, then talk
   normally, then stay silent.
5. Switch to another app while the microphone is on, then come back: *Voice* is off.

---

## M4: Art direction, polish, photo mode and VMD playback

**Goal.** It looks and feels finished: the definition of done.

**Scope**

- [ ] Studio:
  - cyclorama backdrop with gradient, vignette and grain;
  - golden-hour key, fill and rim lights, with a slow light drift;
  - fresnel rim injection;
  - contact shadow (high tier) and blob shadow (low tier);
  - self-shadow on the high tier;
  - outline tuning and the *Soften shine* option.
- [ ] Final UI:
  - tray with auto-hide;
  - bottom sheets that become a side panel on landscape screens 900 px and wider;
  - custom icon set, M PLUS 2 typography, UI motion tokens and toasts;
  - polished empty, loading and error states;
  - *About this model* (credits, capabilities, diagnostics, detected hair chains).
- [ ] Web Audio UI sounds (tick, sheet, reaction pop, shutter, mic), with mute and
      volume persisted.
- [ ] Photo mode:
  - UI hidden;
  - optional 3 s timer;
  - 2× offscreen render, with transparent-background option;
  - Web Share with files, falling back to download (or the artifact's downloads
    capability).
- [ ] VMD playback:
  - dance mode via the loader;
  - play, pause, scrub and loop;
  - blink and lip sync layered only on morphs the VMD doesn't key;
  - cross-fade in and out of companion mode;
  - physics reset on loop.
- [ ] Installable PWA: manifest, icons, offline shell after the first visit.
- [ ] Accessibility pass (focus, labels, contrast, reduced motion) and a full
      performance pass on device, with numbers in the report.
- [ ] Complete E2E smoke test: load, blink pixel check, head tap starts a reaction,
      photo capture produces a PNG.

**Done when.** The full definition of done (DESIGN §1) holds on your tablet: upload,
then within seconds she is standing in the studio, blinking and breathing, following
your finger, reacting to taps and talking when you speak. It feels charming, not
robotic.

**Tablet checklist (M4)**

1. Fresh install: Add to Home Screen, open it, upload the zip and time how long until
   she is there.
2. Leave the UI alone: the tray hides. Tap the background: it returns.
3. Photo mode: take a photo with the timer. It should land in Photos or Downloads.
4. Load a `.vmd` dance: play, pause, scrub, loop, then stop. She returns to companion
   mode smoothly.
5. Settings: switch quality tiers and *Soften shine*, mute sounds, and *Forget* the
   model.

---

## Later (not committed)

- RAR and 7z archives through a WASM libarchive build.
- Audio-synced VMD playback (a dance with its song), and VMD camera.
- Idle-motion library: short built-in VMD loops blended under the procedural layers.
- Outfit or variant switching for multi-model zips.
- WebGPU renderer path, once the loader's TSL pipeline leaves "experimental".
