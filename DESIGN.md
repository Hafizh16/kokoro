# KOKORO: design

KOKORO is a touch-first web app that turns a user's own MikuMikuDance model into a
companion that lives in the browser. You upload a zip. A few seconds later she is
standing in a warm little photo studio, blinking, breathing and shifting her weight.
She watches your finger, reacts when you tap her and talks when you speak. Nothing
leaves the device.

This document describes *what* we build and *how it should feel*. `ROADMAP.md` covers
the order of work, and `DECISIONS.md` gives the reasoning behind each non-obvious choice.

---

## 1. Goals

**Definition of done.** On a mid-range tablet, the user opens the app and uploads a zip.
Within seconds:

- the character is standing, blinking and breathing,
- she follows the finger with her eyes and head,
- she reacts to taps,
- she talks when the user speaks into the mic,
- and the overall impression is *charming, not robotic*.

**Quality bar.** Portfolio grade. Every motion has intent: easing, overlap,
follow-through. There are no linear tweens, no uniform random jitter, no placeholder
copy and no generic "AI app" styling.

**Non-goals.** Accounts, cloud sync, model editing, audio-file playback, multi-character
scenes and AR. The model never leaves the browser.

---

## 2. What the attached model taught us

The attached model (`Aigis (P3R) V1.7`, PMX 2.0) was inspected with a byte-level PMX
reader and then loaded in a headless-Chromium spike (screenshots are kept privately in
`private-models/spike-evidence/`). Several findings change the design:

| Finding | Consequence for KOKORO |
| --- | --- |
| **All 33 facial morphs are *bone* morphs** (PMX morph type 2). That includes まばたき, あいうえお and 笑い. | The official three.js MMDLoader and `@moeru/three-mmd` do not evaluate bone morphs: with either, this model could not blink or talk. This decided the loader choice (§3). |
| **50 rigid bodies, all static, 0 joints.** | Physics has nothing to simulate: the hair would never move. We add a **secondary-motion fallback** (§7.10) for hair and ribbon bone chains when a model has no dynamic bodies. |
| **The rest pose is a full T-pose** (arms horizontal). | A companion in a T-pose looks like a mannequin. A **relaxed-stance layer** (§7.2) lowers the arms generically for T-pose and A-pose models. |
| Leg IK bones are named `左足ＩＫ` with **full-width** `ＩＫ`. One morph is named `ｳｨﾝｸ２右` in **half-width** katakana. | Name matching uses NFKC normalisation plus alias tables (§7.11). |
| Body bones: `上半身` → `上半身1` → `上半身2` → `首` → `頭`, plus `両目`/`左目`/`右目`. | Breathing and look-at spread rotation across whichever spine bones exist. |
| No surprised-eyes (びっくり), blush (照れ) or half-lidded (じと目) morphs. It does have brows (上/下/困る/怒り/にこり/真面目, with left and right variants), winks and `ω`/`∧`/`ん` mouths. | Reactions are **recipes with fallbacks**, never hard dependencies (§7.8). "Surprised" on this model means brows up, a small お, and a head recoil. |
| `笑い` is labelled "Eyes Wink" in English, but it closes both eyes in a happy arc. | We trust the Japanese name, which is the MMD convention, over the English label. |
| Texture paths are `tex\file.png` (backslashes). The zip names are ASCII. | Paths are normalised. Shift-JIS decoding is covered by synthetic fixtures, because this archive does not exercise it. |
| The material sphere `spa.png` is an *additive yellow rim*. | Sideways-facing surfaces (the sides of the nose, cheek edges) glow warm. This is faithful to MMD, so we keep it by default (§6.2). |
| The README forbids redistribution and asks for credit. The PMX comment reads "Credits: ATLUS, SEGA, EastMilitia". | The model lives only in the git-ignored `private-models/`. The app shows each model's embedded comment under **About this model**. |

Spike results with this model and `@yohawing/three-mmd-loader@0.9.1` + `three@0.184.0`:
the model loads in about 0.3 s (desktop CPU, WASM core), and all 14 texture requests
resolve through an in-memory Blob resolver. Colours are correct (no washed-out look).
Driving the model through the host-rig API, **blink, あ + 笑い, wink + ん, and a 35°
head turn all render correctly**. The spike also showed that morph overrides only reach
the mesh once a mesh is bound through the host rig or an animation. The app always
drives the model through the host rig (§4.2), so this is handled by construction.

---

## 3. Technology choices

Full reasoning is in `DECISIONS.md`. In summary:

| Concern | Choice |
| --- | --- |
| MMD loading and runtime | **`@yohawing/three-mmd-loader` 0.9.1**, pinned exactly and wrapped behind our own `CharacterRig` adapter. It evaluates bone, material and group morphs, append (grant) transforms, IK, SDEF/QDEF skinning, MMD toon/sphere materials with outlines and built-in toon01–10, and Bullet physics (WASM). It also has a host-rig API that takes our procedural pose *before* morphs, IK and physics. |
| Rejected: `three@0.171` + official MMDLoader | No bone morphs (a `TODO` in the source), no material morphs, SDEF approximated. It also ties us to an old three.js. |
| Rejected: `@moeru/three-mmd` 0.2 beta | Its README says bone morphs are "not evaluated yet". Pose overrides are applied *after* physics, so hair would lag the head. |
| three.js | `0.184.0`, pinned to a version the loader is verified against. |
| Archives | **fflate** (async inflate in workers), with our own filename-encoding detection. |
| Build and language | Vite 8, TypeScript strict (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`). |
| UI | No framework: small typed DOM helpers and a ~100-line signal store. The 60 fps loop never competes with framework scheduling. |
| Tests | Vitest (unit). Playwright with Chromium for a smoke test against the private model, which is skipped when the model is absent. |
| Fonts | **M PLUS 2** (variable, Latin and Japanese), self-hosted via `@fontsource-variable/m-plus-2`. Morph and bone names are Japanese, so one family must render both well. |

---

## 4. Architecture

### 4.1 Modules

```
src/
  main.ts                 bootstrap, feature detection, error boundary
  app/                    AppState (signals), render loop, lifecycle (visibility, context loss)
  loading/
    archive.ts            fflate unzip, nested-zip unwrap, archive sniffing (rar/7z/encrypted)
    filenameEncoding.ts   archive-level UTF-8 / Shift-JIS / GBK / CP437 detection
    vfs.ts                virtual file system: normalised path index and basename index
    textureResolver.ts    the MMD texture lookup ladder (§5.3)
    modelHeader.ts        cheap PMX/PMD header reader (name, comment, counts) for the picker
    loadModel.ts          orchestration, progress events, diagnostics, friendly errors
    persistence.ts        IndexedDB "remember my model on this device"
  rig/
    CharacterRig.ts       our adapter over the loader runtime (host pose buffers, VMD mode)
    nameMap.ts            semantic bone/morph channels → indices, NFKC and alias tables
    coords.ts             three ↔ MMD coordinate conversions
    regions.ts            bone → body region (head, face, hand, body) for tap hit-testing
  life/                   behaviour layers, each a pure-ish update(dt, ctx) → contributions
    stance.ts breathing.ts weightShift.ts blink.ts saccades.ts lookAt.ts
    reactions.ts reactionSelector.ts lipSync.ts expressions.ts secondaryMotion.ts
    composer.ts           merges layer outputs into host pose and morph weights
  motion/                 springs (critically and under-damped), easing curves, smooth noise, RNG
  input/                  pointer gesture recogniser (tap, double-tap, drag, pinch), hit-testing
  stage/                  renderer, lights, backdrop, floor shadow, camera rig, quality tiers, photo
  audio/                  mic analyser and vowel estimator, UI sound synth
  ui/                     tray, sheets, expression panel, model picker, toasts, icons
  styles/                 tokens.css, base.css, components
tests/                    vitest specs and fixture builders (zip writer, synthetic spectra)
e2e/                      playwright smoke test (uses private-models/ when present)
```

### 4.2 Frame pipeline

Every frame is an explicit, ordered pipeline. The order matters: procedural motion must
happen **before** IK and physics, so feet stay planted while the hips sway and hair
follows the head.

```
 pointer / mic / timers
        │
        ▼
 1. Intent update        gaze target, taps → reaction requests, mic levels
 2. Life layers          stance, breathing, weight shift, blink, saccades, look-at,
                         reactions, lip sync, pinned expressions, secondary motion
 3. Composer             → host pose (local rotations/translations per bone, MMD space)
                         → morph weights (per morph index)
 4. Loader runtime       bone morphs → append transforms → leg IK → physics → skin sync
 5. Stage                camera rig, light follow, contact shadow, render
```

The loader offers two drive modes, and `CharacterRig` hides both:

- **Companion mode** (default): `runtime.setHostRig()` + `setHostPose()`. We own the
  local pose every frame.
- **Dance mode** (VMD loaded): `setAnimation(vmd)`. The VMD drives the bones, and only
  blink and lip sync are layered in through `morphOverrides`, for morphs the VMD does
  not key. Look-at is off, so the dance is not fought. Switching modes cross-fades
  over 0.4 s from a captured pose.

All per-frame code is allocation-free: preallocated typed arrays and scratch vectors.

---

## 5. Model loading

This is where MMD apps usually break, so the loader is defensive at every step and
explains itself in plain language.

### 5.1 Accepted input

- **A `.zip`** from the *Upload model* button, or drag-and-drop on desktop.
- **Several loose files** (`<input multiple>`). iPadOS's file picker flattens folders,
  so the basename fallback (§5.3) is what makes loose uploads work there.
- **A folder** (`webkitdirectory`) where the browser supports it.
- **A zip nested inside a zip** (a common distribution habit), unwrapped one level.
- `.vmd` files are accepted from the *Motion* button, or picked up automatically if the
  model zip contains them ("This zip also includes 2 motions").

### 5.2 Filename encoding (Shift-JIS and friends)

Japanese zips are usually created on Windows with Shift-JIS names and *without* the
UTF-8 flag. fflate returns such names as latin1 strings, which convert back losslessly
to the original bytes. We then decide **once per archive**, not per file, so names stay
consistent:

1. If the UTF-8 flag is set for an entry, use UTF-8 for that entry.
2. Collect the raw bytes of every non-ASCII name. Try decoders in order: `utf-8`,
   `shift_jis`, `gbk`, using `TextDecoder(…, { fatal: true })`. Among those that decode
   **every** name, a plausibility score picks the winner: kana score up, while
   half-width katakana runs, rare ideographs, box drawing and private-use characters
   score down. Big5 is not a candidate, because almost every Big5 byte sequence is also
   valid GBK; Traditional Chinese names decode as GBK and may be garbled.
3. If nothing decodes cleanly, fall back to CP437 (the zip spec default) and add a
   diagnostic.
4. Normalise to NFC, so macOS-made zips with decomposed kana match the PMX references.
5. Skip junk: `__MACOSX/`, `._*`, `.DS_Store`, `Thumbs.db`, `desktop.ini`.

### 5.3 Texture path resolution (the lookup ladder)

PMX texture references are relative to the model file and frequently wrong. For a
reference `R` from a model in directory `D`, the resolver tries:

1. **Exact.** `normalise(D/R)`: backslashes become `/`, `./` and `..` are collapsed,
   NFC, case-insensitive.
2. **Archive root.** `normalise(R)`, for authors who wrote paths relative to the zip root.
3. **Basename anywhere.** If several files share the basename, pick the candidate whose
   directory shares the most trailing path segments with `R`, then the one closest to
   `D`.
4. **Extension swap.** Same stem with another image extension (`.bmp` ↔ `.png` ↔ `.tga`
   ↔ `.jpg`). This catches "converted the textures, forgot the PMX".
5. **Built-in toons.** `toon01.bmp`–`toon10.bmp` resolve to the loader's bundled
   textures.
6. **Missing.** The material renders with its diffuse colour. A non-blocking notice
   lists what is missing, for example "2 textures weren't in the zip: hair_s.bmp,
   eye2.png. She'll look slightly flat in those spots."

Formats: PNG, JPEG, BMP (including 8-bit palettised), TGA, DDS, and `.spa`/`.sph`
sphere maps (BMP or PNG data under a different extension, detected by magic bytes).
Textures larger than the GPU's `MAX_TEXTURE_SIZE`, or larger than 2048 px on the low
quality tier, are downscaled once at load.

### 5.4 Choosing a model

If several `.pmx` or `.pmd` files are found, a picker sheet lists each with the name
and comment from its header, its path and its vertex count. It flags likely variants
("2 files share most textures: probably outfit variants"). A single model loads
directly.

### 5.5 Progress and errors

Progress is real: *Unpacking 12.4 / 38 MB* → *Reading model* → *Textures 9 / 14* →
*Warming up shaders*. Errors are written for people, not developers:

| Situation | Message (abridged) |
| --- | --- |
| RAR or 7z archive (magic bytes) | "This is a RAR archive. KOKORO can open .zip files. Extract it and upload the files, or re-zip the folder." |
| Encrypted zip | "This zip is password-protected. Extract it with the password first, then upload the files." |
| No model in the upload | "I couldn't find a .pmx or .pmd model in this upload. Found: 14 images, 1 .txt." |
| Only a `.vmd` uploaded | "That's a motion file. Load a model first, then add the motion from *Motion*." |
| `.x` / `.vac` accessories | Ignored, with a note: "Accessories aren't supported yet." |
| Truncated or corrupt PMX | "The model file looks damaged (it ends early). Try downloading it again." |
| WebGL unavailable or context lost | A calm full-screen card with a retry. After a context loss, the model rebuilds from memory automatically. |

Every load also records structured diagnostics: the loader's texture and material
diagnostics plus ours. These are visible under *About this model → Details*.

### 5.6 Persistence

"Remember her on this device" is on by default and can be cleared from Settings. The
original upload (zip or files) is stored in IndexedDB, together with the chosen model
path, so the next visit opens straight into the scene. It is stored locally only and is
never uploaded. The choice is in `DECISIONS.md`.

---

## 6. Rendering and the look

### 6.1 Colour pipeline (avoiding "washed-out PMX")

The usual causes are textures not tagged sRGB (double-encoded gamma), tone mapping
applied to toon colours, and over-driven ambient and emissive terms. Our rules:

- `renderer.outputColorSpace = SRGBColorSpace`, `toneMapping = NoToneMapping`, with
  `ColorManagement` enabled.
- Colour textures are sRGB. Toon ramps are `NoColorSpace`. The loader already does
  this, and the spike confirmed it.
- Light intensities are tuned so a flat-lit diffuse texel renders within a small
  tolerance of its texture value. This is an automated check in the e2e smoke test,
  which samples face and hair pixels.

### 6.2 Character shading

We use the loader's MMD toon material: diffuse, toon ramp, sphere (multiply and add),
specular, and MMD edge outlines. On top of it:

- **Rim light.** A warm fresnel rim is injected by chaining `onBeforeCompile`
  (preserving the loader's own hook, with a custom program cache key). It is masked to
  the side facing the key light, so it reads as golden-hour backlight, not as a glow.
- **Outline.** We keep each model's own edge colour and size, globally scaled to 0.85,
  and warm-tinted towards the ink colour, so the line is thin and soft rather than
  black.
- **Sphere add.** Kept faithful by default. *Settings → Look → Soften shine* scales
  additive spheres to 0.6 for models like this one, where the rim sphere is strong.

### 6.3 The studio ("cozy photo studio at golden hour")

- **Backdrop.** A seamless paper sweep (a curved cyclorama mesh) with a vertical
  gradient from peach `#F3DCC8` at the top to warm off-white `#F7F1EA` at the floor
  line. It has a very soft vignette and a static 2 % grain texture against banding.
  There is no visible horizon.
- **Key light.** Warm (about 3400 K, `#FFD6A8`), from camera-left at about 35°
  elevation, as if late sun came through a window.
- **Fill.** A hemisphere light (peach sky, warm-grey ground) keeps shadows soft.
- **Rim.** A gold back-light, camera-right (see §6.2).
- **Floor shadow.** On high quality, a contact shadow: depth rendered from below at
  512 px, blurred, and multiplied onto the floor in warm brown, not grey. On the low
  tier it becomes a blob shadow made of two foot ellipses and a soft body ellipse that
  track the foot bones. Self-shadowing on the character is on the high tier only.
- **Light behaviour.** Very slow drift of the key light, about 1° over 40 s, using
  smooth noise. It is imperceptible as motion but keeps the image from feeling frozen.

### 6.4 Quality tiers (adaptive)

| Tier | DPR cap | Contact shadow | Self-shadow | MSAA |
| --- | --- | --- | --- | --- |
| High | 2.0 | 512 px, every frame | 2048 px | 4× |
| Medium | 1.5 | 256 px, every second frame | off | 4× |
| Low | 1.25 | blob shadow | off | off |

An exponential moving average of frame time drives the tier. It steps down when frames
average more than 18 ms for 2 s and steps up when they average under 11 ms for 6 s,
with hysteresis and no flapping. The starting tier is chosen from GPU and renderer
hints and the screen size. Rendering pauses when the tab is hidden.

---

## 7. The life engine

### 7.1 Motion principles

- **Springs over tweens.** Positional and rotational targets go through critically
  damped or lightly under-damped springs (ζ ≈ 0.8–1.0). Changing the target mid-motion
  then stays continuous. Tweens are used only for authored envelopes, and always with
  easing.
- **Eyes lead, head follows, body settles.** Roughly 0 ms, 80 ms and 200 ms lags,
  coming from the spring stiffness ratios rather than hard delays.
- **Asymmetric timing.** Blinks close faster than they open. Breaths inhale faster
  than they exhale. Reactions attack faster than they release.
- **No exact repetition.** Every period is randomised (±15–30 %), and continuous
  wander uses two octaves of smooth value noise. Nothing uses uniform white-noise
  jitter.
- **Overlap and follow-through.** A reaction kicks the head spring with an impulse, so
  the head overshoots and settles naturally. Morphs start about 40 ms after the head
  moves. The upper body follows the head with a soft spring.
- **Restraint.** Idle amplitudes are small. If an idle motion is noticeable on its own,
  it is too big.

### 7.2 Relaxed stance

Many models (including this one) rest in a T-pose or a stiff A-pose. At load time we
measure each upper arm's rest direction (腕 → ひじ) in world space and compute the
rotation that brings it to about 72° below horizontal, slightly forward. That rotation
is converted to the bone's local space, respecting PMX local axes. The stance also adds
a 12° forward elbow bend, slight wrist pronation and a natural finger curl (index 10°,
growing to pinky 22°, with thumbs relaxed). It applies whatever the starting angle, so
A-pose models get a gentler correction. If the arm bones are missing, the stance step
is skipped.

### 7.3 Breathing

At rest the rate is about 14 breaths per minute (4.3 s ± 15 % per cycle), with a shaped
curve: 40 % inhale with an ease-in-out, 60 % exhale with a long tail.

- 上半身 and 上半身2 pitch back by about 0.6° and 0.4°.
- The shoulders (肩) lift by about 0.5°.
- The neck counter-rotates so the head stays stable, which is what real heads do.

After a "surprised" reaction the rate rises to about 22 breaths per minute and eases
back over about 8 s, so emotional state carries continuity.

### 7.4 Weight shift

Weight shifts are *events*, not a sine wave. Every 8–20 s she shifts her weight to the
other leg over about 1.4 s with an ease-in-out:

- センター or グルーブ translates sideways by about 1.2 % of model height.
- 下半身 rolls a little.
- 上半身 counter-rolls, so the head stays near the centre line.

Leg IK keeps the feet planted. Between events a small two-octave noise sway keeps her
from freezing. Models without leg IK get a rotation-only sway at half amplitude.

### 7.5 Blinking

- **Intervals.** Drawn from a log-normal distribution: median about 3.2 s, clamped to
  between 1.0 and 9 s.
- **Shape.** Close in about 70 ms (ease-in), hold for 30–50 ms, open in about 150 ms
  (ease-out).
- **Double blinks.** 12 % of blinks are doubles, with the second one 180–260 ms after
  the first.
- **Triggered blinks.** A gaze shift larger than about 20°, a tap reaction and the end
  of a sentence in mic mode each trigger a blink, as human blinks cluster around these
  moments.
- **Morph fallbacks.** If there is no まばたき, we use ウィンク + ウィンク右 (or the
  L/R pair). With nothing at all, blinking is reported as unavailable.

### 7.6 Saccades and idle gaze

- **At rest.** With no touch she looks at the camera, that is, at you.
- **Micro-saccades.** Every 0.4–2.5 s the eyes jump 1–3° around the current target in
  about 45 ms.
- **Glances away.** Every 6–14 s she glances 8–15° to the side or down, as if
  thinking, for 0.8–2 s. The head follows by about 30 %, then returns.
- **Long inactivity.** After 45 s she does an occasional slower look around the room.

### 7.7 Look-at

- **Target.** The finger, a mouse hover or the camera, projected to a point in front of
  the face plane. The target itself passes through a light filter. A target jump larger
  than about 10° triggers an eye saccade rather than a smooth slide.
- **Distribution.** Desired yaw and pitch are split across the chain:
  - The **eyes** take up to ±14° yaw and ±9° pitch, on a fast spring (≈ 50 ms). We
    drive 両目 when it has append children, and otherwise 左目 and 右目 directly.
  - The **head and neck** take the rest, on a slower spring (≈ 250 ms, ζ = 0.85, a
    barely visible settle). The split is about 60 % head and 40 % neck.
  - The **upper body** joins for yaws beyond about 25°, with up to 10° on the slowest
    spring.
  - **Head roll** follows yaw (yaw × 0.12): a small curious tilt toward where she
    looks.
- **Limits.** Combined head and neck: yaw ±42°, pitch from −18° (down) to +24° (up),
  with soft clamping (tanh knee) so she never hits a wall.
- **Release.** When the finger lifts, her gaze lingers for 0.6–1.2 s, then drifts back
  to the camera over about 1 s.

### 7.8 Tap reactions

**Hit-testing.** Taps raycast against the skinned mesh using three.js CPU skinning for
raycasts, once per tap. The face hit is classified by the dominant bone among the hit
triangle's vertex weights, then mapped through the bone hierarchy:

- Descendants of 頭 are split into **face** (normal facing forward, below the brow
  line) and **head** (top or back, and hair).
- Descendants of 手首 are **hand**.
- Everything else is **body**.

Regions are deliberately coarse. Every reaction is tasteful and non-sexual, and no
region gets a flirtatious response.

**Reactions** are recipes: weighted morph channels, a head impulse, an optional gaze
override, and an envelope (attack, hold, release). Each lists fallbacks for when its
morphs are missing.

| Reaction | Typical region | Recipe (with this model's morphs in brackets) |
| --- | --- | --- |
| Pleased (pat) | head | Eyes close happily (笑い), soft smile (にこり brows + ω), head tilts *into* the pat and dips 4°, slow exhale. |
| Surprised | face | Brows up (上), small お, a quick 5° recoil with a little overshoot, eyes widen if a morph exists. Then she softens into a smile. |
| Shy | hand, face | Gaze drops to the tapped hand, then returns, half smile (にこり 0.6), head turns slightly away, 照れ blush if present. |
| Pout | body, repeated | Troubled or angry brows at low weight (困る 0.5), ∧ or ω mouth, a small head shake, gaze held on you. |
| Flustered (escalation) | 3+ taps within 4 s | Winks or happy eyes, quick double nod, giggle-like breathing bursts. |

**Selection logic** (pure and unit-tested, with injected RNG and clock):

- Candidates come from the region table with weights.
- Candidates whose essential channels are missing on the model are filtered out.
- **The previous reaction is excluded**, so the same one never plays twice in a row.
- An escalation counter increases with taps inside a 4 s window and decays after that.
- A tap during an active reaction's attack is ignored (debounce, 350 ms). A tap later
  in the reaction interrupts it with a cross-fade.
- If no candidate survives, a motion-only nod plays.

**Envelope.** Attack 120–220 ms (ease-out cubic), hold 0.6–1.4 s with small secondary
motion, release 350–600 ms (ease-in-out). A soft UI "pop" plays, with pitch varied per
reaction. Android devices get an 8 ms haptic tick.

### 7.9 Mic lip sync (opt-in)

**Capture.** `getUserMedia` with echo cancellation, noise suppression and auto gain,
feeding an `AnalyserNode` (FFT 1024 at 48 kHz). The mic needs a secure context (HTTPS).
A clear indicator shows whenever the mic is live, and it stops automatically when the
page is hidden.

**Openness**

1. Compute the RMS level in dB.
2. An adaptive noise floor tracks a slow minimum.
3. A gate with hysteresis opens 6 dB above the floor and closes at 3 dB.
4. Openness is mapped from 0 to 1 with a soft-knee curve.
5. Smoothing is asymmetric: about 35 ms attack and 110 ms release.

**Vowel estimate**

1. Rough formant proxies: F1 is the spectral centroid of 250–1000 Hz; F2 is the
   centroid of 1000–3000 Hz.
2. Compute the soft distance to vowel prototypes in (F1, F2) space. Prototypes:
   あ (850, 1250), い (300, 2300), う (330, 1300), え (500, 1900), お (500, 850).
   They adapt slightly to the speaker by tracking running F1/F2 ranges.
3. A softmax turns distances into weights.
4. To prevent flicker, a vowel needs a 12 % margin and a 60 ms minimum hold before it
   takes over, and vowel weights are smoothed with a time constant of about 80 ms.
5. Final morph weights are vowel weights × openness, capped at 0.9 so the mouth never
   over-opens.
6. When the level drops sharply, ん closes the mouth briefly (or the mouth simply
   relaxes if there is no ん).

**Speech body language.** Amplitude peaks add tiny head nods (about 1.5°, on a spring),
and blinks gather at pauses. This is the biggest single "alive" boost in talking mode.

**Degradation.** Vowel morphs fall back to あ alone (openness only) if the others are
missing. If the mic is refused or blocked, the button explains why and offers nothing
broken.

### 7.10 Secondary motion fallback (hair and ribbons)

If a model has dynamic rigid bodies, the loader's Bullet physics handles hair and
skirts, and the *Physics* toggle switches it on and off.

If it has **none** (like this model), we detect bone chains of at least 2 bones whose
names match hair, ribbon, skirt or accessory patterns (`髪|ﾊﾈ|毛|hair|ribbon|リボン|
スカート|skirt|tail|ears?`). Each chain is driven by a light verlet spring (stiffness
falling off along the chain, angle limit 25°) that reacts to head and body motion. It
runs inside the host pose, before skinning, and the same *Physics* toggle controls it.
Detected chains are listed under *About this model* so surprises are explainable.

### 7.11 Name mapping and graceful degradation

Names are normalised with NFKC (full-width ＩＫ → IK, half-width ｳｨﾝｸ → ウィンク,
full-width digits → ASCII), whitespace is trimmed, and Latin is lowercased. Lookup
order:

1. Japanese standard name.
2. Alias table: variants, common typos and romanisations.
3. The PMX English-name field.
4. Structural fallback for bones, such as "the child of 首 with the most descendants is
   the head".

Example channels and aliases:

| Channel | Aliases (excerpt) |
| --- | --- |
| head / neck / upperBody / upperBody2 | 頭, head · 首, neck · 上半身, upper body · 上半身2, upper body2 |
| eyes / eyeL / eyeR | 両目, eyes · 左目, eye_l, left eye · 右目, eye_r, right eye |
| blink | まばたき, 瞬き, blink, まばたき2 · pair fallback: ウィンク/ウィンク右, ウィンク２/ウィンク２右 |
| smileEyes | 笑い, わらい, 笑顔, smile |
| a i u e o | あ, あ２, a, ah · い, i · う, u · え, e · お, o |
| mouth extras | ω, ∧, ん, ワ, ▲, 口角上げ, にやり |
| brows | 真面目, 困る, にこり, 怒り, 上, 下 (+ 左/右 variants) |
| blush / surprised eyes | 照れ, blush · びっくり, 驚き, surprised |

Every behaviour declares the channels it needs. The **Model capabilities** card shows
what was found and what is degraded. For example: "No blink morph; blinking uses the
winks. No ‘surprised’ eyes; surprise uses brows only."

### 7.12 Composer rules

- **Bones.** final local rotation = stance × weightShift × breathing × lookAt ×
  reaction × speechNod × secondary. These are quaternion products of small, bounded
  offsets in bone-local MMD space.
- **Eye morphs.** The blink weight is multiplied by (1 − smileEyes). This avoids
  double-closing artifacts where two lid morphs stack through the eyeball.
- **Mouth.** Reaction mouth shapes are multiplied by (1 − speakingLevel × 0.8), so
  speech wins but the smile is not erased.
- **Pinned expressions** from the panel combine by `max()` with the life layers. A
  pinned まばたき suspends blinking.
- **Clamping.** Totals are clamped to [0, 1] per morph. Lid and mouth groups have
  group caps so morphs cannot stack past what the face can take.

---

## 8. Interaction

### 8.1 Gesture arbitration

| Gesture | Starts on character | Starts on background |
| --- | --- | --- |
| Tap (< 250 ms, < 10 px movement) | Reaction | Shows the tray if it is hidden |
| Drag (one finger) | She follows the finger; camera stays put | Orbit camera (with inertia); **she also follows the finger** |
| Pinch (two fingers) | Zoom | Zoom (and vertical pan by two-finger drag) |
| Double-tap | Two taps, so two reactions | Reset camera (eased, 600 ms) |
| Long press (500 ms) | Opens the expression panel | – |
| Mouse (desktop) | Hover sets the gaze, click taps, wheel zooms, drag orbits, double-click resets. Keys: `E` expressions, `P` photo, `M` mic. |

### 8.2 Camera

- **Auto-framing.** Framing comes from bone positions (head height, foot height), so
  any model scale works. MMD units vary widely; this one is about 21 units tall.
- **Default framing.** A three-quarter shot from the knees up. Her face is readable on
  a tablet and she still feels present. Portrait and landscape have separate presets.
- **Limits.** Yaw is free. Pitch is clamped from −5° to +35°. Zoom runs from the whole
  body to the face.
- **Motion.** Orbit inertia decays with a time constant of about 0.3 s. All camera
  transitions use spring or ease-in-out curves, never linear.

### 8.3 Photo mode

- **Entering.** The tray slides away, and the only controls left are a shutter and a
  close button, both small and semi-opaque. A 3-second timer is optional.
- **Capture.** The frame is rendered offscreen at 2× resolution (up to 4096 px), with
  optional "no backdrop" for a transparent PNG.
- **Saving.**
  - On mobile, saving uses the Web Share API with files when available, so the photo
    goes straight to Photos.
  - Otherwise, it downloads.
  - In the claude.ai artifact preview, it uses the platform's downloads capability.
- **Feedback.** A soft shutter sound (synthesised) and a quick 120 ms warm flash.

---

## 9. Interface

### 9.1 Visual language

**Palette.** One warm family with one accent. No gradients in the UI chrome; the only
gradient is the studio backdrop.

| Token | Value | Use |
| --- | --- | --- |
| `--paper` | `#F7F1EA` | App background, floor |
| `--peach` | `#F3DCC8` | Backdrop top |
| `--surface` | `#FFFBF6` | Tray, sheets |
| `--line` | `#E8DACB` | Hairlines, dividers |
| `--ink` | `#33281F` | Primary text and icons (13.9:1 on surface) |
| `--ink-2` | `#6B5A4E` | Secondary text (6.4:1) |
| `--accent` | `#B94E26` (persimmon, 柿色) | Active states, slider fills, mic-live dot. 4.9:1 as text; white on it is 5.0:1. |

**Type.** M PLUS 2. UI text 15 px at weight 500, headings 20–22 px at weight 650,
tabular numerals for sliders. Labels are in sentence case, with no all-caps eyebrows.

**Shape.** 16 px radius on sheets, 14 px on buttons, 999 px only on the mic dot.
Panels have a 1 px `--line` border plus one soft, low shadow (`0 8px 24px` at 8 %
warm brown). There is no glassmorphism or blur.

**Icons.** A custom inline SVG set on a 24 px grid: 1.75 px strokes, round caps,
consistent metaphors. There are no emoji anywhere.

**Motion.** UI enters with `cubic-bezier(.2,.8,.2,1)` over 220 ms and exits faster
(160 ms). Sheets use a spring-like overshoot of at most 2 %.
`prefers-reduced-motion` shortens UI motion and softens camera moves. The character's
life stays on, but gentler.

### 9.2 Layout

- **Stage.** Full-bleed WebGL canvas, honouring `env(safe-area-inset-*)`.
- **Bottom tray.** Centred, 64 px tall, with 52 px targets: *Upload*, *Expressions*,
  *Mic*, *Motion*, *Photo*, *Settings*.
  - It hides after 4 s without UI interaction (fade and 12 px slide, 320 ms).
  - It reappears when the background is tapped or the edge is swiped up.
  - It never hides while a sheet is open or the mic is live.
- **Sheets.** Bottom sheets on phones and portrait tablets. On landscape screens 900 px
  and wider they become a side panel, so she stays visible while you adjust
  expressions.
- **Toasts.** Top-centre and non-blocking, for things like missing textures or "mic
  on".

### 9.3 Panels

- **Expression panel.** Lists every morph, grouped by PMX panel (eyebrows, eyes,
  mouth, other), plus a "Detected" group for semantic channels.
  - Each row shows the Japanese name, the English name if one exists, and the morph
    type in small text (bone, vertex, material, group).
  - Tapping a row previews it: ease in, hold for 0.8 s, ease out.
  - The slider pins an intensity. Pinned rows get an accent marker, and a *Clear all*
    button resets them.
  - A search field filters by Japanese or English name, which helps with 100+ morph
    models.
- **Settings.**
  - Physics or secondary motion
  - Quality (Auto, High, Medium, Low)
  - Soften shine
  - UI sounds and volume
  - Remember model on this device, and Forget
  - Reduced motion (follows the OS by default)
- **About this model.** The name and comment (credits) from the file, the capabilities
  card, diagnostics, and detected hair chains.

### 9.4 States

- **First run, no model.** The studio is lit and empty, with a single card: *Bring
  your companion home*, an **Upload model** button, and one line: "A .zip with a .pmx
  and its textures works best. Everything stays on this device."
- **Loading.** Real progress (§5.5). When the model is ready, she appears with a short
  fade-up and an immediate first blink and settle, so she feels like she arrived
  rather than popped in.
- **Errors.** The friendly copy in §5.5, always with a next step.

### 9.5 UI sounds (Web Audio, synthesised, no files)

| Sound | Synthesis |
| --- | --- |
| Tick (buttons) | 1.4 kHz sine with a 3 ms attack and 60 ms exponential decay, low-passed, −26 dB |
| Sheet open / close | Two-note rising or falling sine pair (a fifth), 90 ms |
| Reaction pop | Short pitched blip; pitch varies per reaction (pleased is higher, pout lower) |
| Shutter | Filtered noise burst and a click |
| Mic on / off | Soft two-tone |

The AudioContext is created on the first gesture. Mute and volume persist.

### 9.6 Accessibility

All controls have `aria-label`s, visible focus rings in the accent colour and keyboard
access. Contrast meets WCAG AA. Sliders expose values. Reactions never rely on sound
alone.

---

## 10. Performance plan

**Target.** 60 fps on a mid-range tablet (iPad 9th gen or Galaxy Tab S6 Lite class)
for a model of about 20–60k triangles.

**Budget per frame** (16.6 ms):

| Work | Budget |
| --- | --- |
| Life layers and composer | ≤ 0.5 ms |
| Loader runtime (WASM morphs, append, IK) | ≤ 2 ms |
| Physics | ≤ 2 ms |
| Render | ≤ 9 ms |

**Techniques**

- Allocation-free loops.
- The model is drawn once plus outline proxies; contact-shadow and self-shadow passes
  are tiered.
- Materials and shaders are compiled during the loading screen (`renderer.compileAsync`)
  so the first frames don't hitch.
- Physics steps at a fixed 60 Hz with up to 3 substeps.

**Monitoring.** A `?debug` overlay shows frame time, tier, draw calls, triangles and
runtime timings. Milestone reports include numbers from it.

---

## 11. Privacy and licensing

- **No network for user data.** Models, textures, motions and microphone audio never
  leave the browser. There is no analytics. Fonts and assets are self-hosted.
- **Persistence is local and clearable** (IndexedDB).
- **Private models stay private.** `private-models/` is git-ignored. Test screenshots
  of private models go to ignored folders. Builds never embed a model.
- **Credits.** The app shows each model's embedded credits, honouring the common MMD
  credit requirement.

---

## 12. Testing strategy

### Unit tests (Vitest)

- **Filename encoding.** Synthetic zips built by an in-test zip writer, covering
  Shift-JIS without the UTF-8 flag, UTF-8 with and without the flag, GBK, CP437 ASCII,
  mixed flags, NFD names and junk entries.
- **Texture resolution.** Exact match, case differences, `\` vs `/`, `./` and `..`,
  wrong directory, basename collisions resolved by path similarity, extension swap,
  toon builtins, and missing files.
- **Name mapping.** Standard names, NFKC variants (`ＩＫ`, `ｳｨﾝｸ２右`), the English
  field, alias hits, structural bone fallbacks and missing channels.
- **Reaction selection.** No repeats, region weights, filtering of unavailable
  reactions, escalation and decay, debounce and interrupt, and deterministic output
  with a seeded RNG.
- **Lip sync.** The vowel estimator on synthetic formant spectra, gate hysteresis, and
  flicker suppression.
- **Motion.** Spring stability across frame rates (30, 60 and 120 Hz give the same
  outcome within tolerance), plus easing endpoints.
- **Gestures.** The gesture recogniser state machine on synthetic pointer streams.
- **Model headers.** The PMX/PMD header reader, including Shift-JIS PMD names.

### E2E smoke test (Playwright, Chromium, SwiftShader)

Runs against the private model when present:

1. Load the zip.
2. Assert there are no error toasts.
3. Assert a blink changes eye pixels.
4. Sample colours against the texture values.
5. Tap the head and assert a reaction starts.

Outputs go to ignored folders.

### Manual device checklist per milestone

The checklist is in `ROADMAP.md`.

---

## 13. Where you test it

| Channel | Setup | Mic | Save PNG | Notes |
| --- | --- | --- | --- | --- |
| **GitHub Pages** (recommended) | Needs a GitHub repo for this project | Yes (HTTPS) | Yes | Stable URL. Installable to the home screen; works offline after the first visit (M4). |
| **Private claude.ai artifact** | None: I publish each build; only you can see it | No (the sandbox blocks the mic) | Yes (downloads capability) | Instant preview link. WASM under its CSP is verified in M1; if that fails, this channel is dropped. |
| **LAN dev server** | Run it on your own computer: `npm run dev:lan` | Yes (self-signed HTTPS) | Yes | Your tablet opens `https://<computer-ip>:5173` after you accept the certificate warning. |

The app is built with relative paths, so it works from any sub-path.

---

## 14. Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| The loader is pre-1.0 (0.9.x); APIs move before the 1.0 freeze. | Exact pin. All use goes through `CharacterRig`. Upgrades are tested against the private model. |
| The host-rig API is low-level and lightly documented. | The spike verified head rotation and morphs through it. Coordinate conventions for arms and hips are verified first thing in M2, with visual tests. |
| iOS Safari memory pressure and WebGL context loss with large textures. | Downscale oversized textures. Release decoded blobs after upload. Rebuild on `webglcontextrestored`. |
| Odd zips (RAR, 7z, nested, encrypted, broken names). | Sniffing, clear guidance and CP437 fallback with diagnostics. RAR/7z support could come later through a WASM libarchive. |
| Behaviours feel mechanical on models with unusual rigs. | Capability detection, conservative limits, a structural bone fallback, and per-behaviour degradation with explanations. |
| The artifact sandbox blocks the mic and maybe WASM. | GitHub Pages and LAN channels are the full-feature paths. |
