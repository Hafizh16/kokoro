# KOKORO: decision log

Each entry records what was decided, why, and what it costs. Newest entries go at the
bottom. Evidence from the attached model is in DESIGN §2.

---

## D-001 · MMD loader: `@yohawing/three-mmd-loader` (pinned 0.9.1)

**Options evaluated** (2026-12-18). Each was evaluated by reading its source or README
and, for the winner, by loading the attached model:

| | three@0.171 + official MMDLoader/MMDAnimationHelper | `@moeru/three-mmd` 0.2.0-beta.4 | **`@yohawing/three-mmd-loader` 0.9.1** |
| --- | --- | --- | --- |
| Bone morphs | ✗ (`// TODO: implement`) | ✗ ("not evaluated yet") | ✓ (in the WASM runtime) |
| Material morphs | ✗ | ✓ | ✓ (since 0.9.1) |
| IK / append (grant) | ✓ | ✓ | ✓ (mmd-anim WASM) |
| Physics | ammo.js (asm.js, large) | plugins (ammo, spring bones) | Bullet WASM, MMD-tuned |
| SDEF / QDEF | approximated | SDEF ✓ | ✓ / ✓ |
| BMP / TGA / DDS / toon01–10 | ✓ / ✓ / ✗ / ✓ | TGA ✓, others not checked | ✓ / ✓ / ✓ / ✓ |
| In-memory textures | via LoadingManager URL modifier | not checked | `TextureResolver` returning `Blob` ✓ (verified) |
| Procedural pose *before* morphs, IK and physics | possible only by forking the helper's update order | overrides applied *after* the update (hair lags the head) | `setHostRig` / `setHostPose` ✓ |
| three.js version | frozen at r171 | ≥ 0.184 | ≥ 0.176 |
| Maintenance | removed upstream in r172 | active, beta | active, pre-1.0 with a published migration path |

**Decision.** `@yohawing/three-mmd-loader`, pinned exactly.

**Why.** Every facial expression on the attached model is a bone morph. The other two
options cannot make this model blink, smile or talk, which fails the definition of
done outright. With yohawing, the spike showed correct colours, working bone morphs
(まばたき, あ + 笑い, wink + ん) and a head rotation through the host rig, with a
load time of about 0.3 s.

**Costs and mitigations**

- **Pre-1.0 API churn.** Exact pin; one adapter (`CharacterRig`) is the only importer.
- **About 2.5 MB of WASM** (animation and physics). It is fetched once and cached; the
  physics module loads only for models that need it.
- **The host-rig API is low-level.** Coordinates are verified with visual tests at the
  start of M2.
- **Gotcha found in the spike.** Morph overrides reach the mesh only after a mesh is
  bound (by `setHostRig` or `setAnimation`). We always bind.

## D-002 · three.js pinned to 0.184.0

The loader's changelog says its non-WebGPU entry points are checked against three.js
0.176 and 0.184, and the spike ran on 0.184.0. The latest release (0.187) would gain
nothing we need, and it adds an unverified combination. We revisit this when the
loader moves.

## D-003 · Zip: fflate plus our own filename decoding (not JSZip)

- fflate inflates asynchronously in workers and is several times faster and smaller.
  That matters for 50–200 MB model zips on tablets.
- fflate returns non-UTF-8 names as latin1, which converts back losslessly to the
  original bytes. Verified with a hand-built Shift-JIS zip: `初音ミク/テクスチャ/顔.png`
  round-trips exactly.
- JSZip's `decodeFileName` hook would also work, but JSZip is slower and synchronous
  on the main thread.

## D-004 · Filename encoding is decided per archive, not per entry

Per-entry guessing can decode a short name as GBK and its neighbour as Shift-JIS,
which breaks texture lookups. One decision per archive (the first decoder in
`utf-8 → shift_jis → gbk` that decodes *all* non-ASCII names, with a plausibility
score as tie-break and CP437 as last resort) keeps paths consistent. The UTF-8 flag
still overrides per entry. Uses the platform `TextDecoder`, available in browsers and
Node 22 (so it is unit-testable). No extra library is needed.

## D-005 · Everything procedural goes through the host rig, before morphs, IK and physics

Writing bone rotations *after* the runtime has evaluated means physics and IK never
see them. Hair would hang where the head *was*, and feet would slide during sway.
Feeding a full local pose through `setHostPose` keeps the MMD evaluation order intact:
our pose, then bone morphs, append, IK, physics and skinning. VMD playback uses the
loader's normal animation path instead, and we cross-fade between the two modes.

## D-006 · A relaxed-stance layer, computed per model

The attached model rests in a T-pose. Instead of hard-coding angles, the stance is
computed from each arm's rest direction, so T-pose and A-pose models both end at the
same natural angle. This moves from M2 into M1, because a T-posed first impression
undermines every later milestone.

## D-007 · Secondary-motion fallback for models without dynamic rigid bodies

The attached model has 50 static bodies and 0 joints, so Bullet would do nothing and
the *Physics* toggle would be a placebo. A small verlet spring over detected hair and
ribbon bone chains gives her hair life. It is off whenever real dynamic bodies exist,
it shares the *Physics* toggle, and the chains it found are listed under *About this
model*. There is a risk of a false-positive chain on unusual rigs, which is why it is
listed, bounded to 25° and switchable.

## D-008 · No tone mapping; sRGB output; faithful MMD shading by default

Tone mapping (ACES, AgX) desaturates and compresses toon ramps, which is one root of
the "washed-out MMD" look. We keep `NoToneMapping` with sRGB output and correctly
tagged textures, and tune light intensities against texture values with an automated
pixel check. The model's own additive sphere (strong on this model's nose and cheek
edges) stays faithful by default, with an opt-in *Soften shine* setting rather than a
silent change to the author's material.

## D-009 · Testing channels: GitHub Pages first, private artifact for previews, LAN for development

The claude.ai artifact sandbox blocks microphone access (only speech-to-text
dictation is offered, and lip sync needs raw audio). It can save files through its
`downloads` capability. So an artifact is a good zero-setup preview, but not the
full-feature channel. GitHub Pages gives a stable HTTPS URL (mic allowed), and needs a
repository. A LAN dev server with self-signed HTTPS covers local development. Whether
the artifact CSP allows WASM is verified in M1.

## D-010 · No UI framework

The UI is a tray, a few sheets and a list. A ~100-line signal store and typed DOM
helpers keep the bundle small and keep the 60 fps loop free of framework scheduling.
The expression list is virtualised only if a model has more than about 150 morphs.

## D-011 · Typography: M PLUS 2, self-hosted

Bone and morph names are Japanese, so the UI face must set kana, kanji and Latin with
one voice. M PLUS 2 is clean and warm without being bubbly, it is variable, and
Fontsource ships it in unicode-range chunks, so Japanese glyphs download only when
used. It is self-hosted so the app works offline and makes no third-party requests.

## D-012 · One accent: persimmon `#B94E26` (柿色)

It is a warm, traditional Japanese colour that belongs to golden hour without
shouting. It has 4.9:1 contrast as text on the panel surface `#FFFBF6`, and 5.0:1 for
white on it, so it passes WCAG AA either way. A lighter persimmon (`#C9562C`, 4.2:1)
was rejected for failing AA on small text.

## D-013 · Remember the model locally, on by default

The definition of done says the character is there "within seconds". A tablet user
re-uploading a 60 MB zip every visit contradicts that. The original upload is stored
in IndexedDB on the device only. It is clearly labelled, with *Forget* in Settings.

## D-014 · The finger is always a gaze target, even while orbiting the camera

The spec has one finger orbit the camera off-character and also has her follow the
finger. Both happen together: when you drag the background she turns the scene *and*
watches your finger, which reads as attentive rather than as a mode switch. Drags that
start on her never orbit, so she can be "touched" without the world spinning.

## D-015 · Tap regions from skin weights, not bounding boxes

Bounding boxes misfire on long hair, big sleeves and props. Classifying by the hit
triangle's dominant bone, mapped through the bone hierarchy, works for any rig. The
face/head split uses the hit normal relative to the head bone. Regions stay coarse
(head, face, hand, body) by design, so every response stays tasteful.

## D-016 · Reactions are recipes with fallbacks

The attached model has no surprised-eyes or blush morphs, and other models will lack
different ones. Each reaction is a list of weighted semantic channels plus a head
impulse and an optional gaze override, and each channel has fallbacks. Reactions whose
*essential* channels are missing are filtered out before selection. If nothing
remains, a motion-only nod plays.

## D-017 · TypeScript pinned to 6.0.3

typescript-eslint 8.76 supports TypeScript below 6.1, and the strict type-checked lint
rules are part of `npm run check`. TypeScript 7 is faster, but a lint step that silently
stops understanding the code is worse than a slower compile. Revisit when
typescript-eslint supports 7.

## D-018 · Host rig: no protected bones, IK controllers declared as goals

The WASM host rig takes two lists. "Driven" bones are *protected*: append (付与) and IK
never change them. "Goals" are the IK controllers whose positions the solver reads.
Protecting every bone broke two things: IK chains refused to run ("IK chain can move
host-driven bone"), and 両目 could not move 左目/右目 through append. So no bone is
protected. Every bone still takes our local pose each frame, and append and leg IK run
afterwards, exactly as under a VMD. The `足ＩＫ`/`つま先ＩＫ` controllers are goals,
so their rest positions keep the feet planted when the hips sway in M2.

## D-019 · A direct driver for PMD models and WASM failures

The loader only gives PMX files the WASM runtime. PMD models, and PMX models whose WASM
core fails, get the TypeScript runtime, which has no host rig. For those, morphs go in
as overrides, and our bone rotations are written onto the three.js skeleton after the
runtime's update (rest × pose, converted from MMD to three.js space). Leg IK still runs
inside the update on rest legs. The rest of the app never knows which driver it got.
This path is less exercised than the host rig (there is no PMD test model yet).

## D-020 · The upload button accepts any file type

iPadOS maps `accept` extensions to system types. `.pmx`, `.pmd`, `.vmd`, `.spa` and
`.tga` have none, so those files appear greyed out and can't be picked. The file input
therefore sets no `accept` filter. Files are identified by their magic bytes anyway
(DESIGN §5), so nothing is lost.

## D-021 · Unzip lazily, in a worker

The archive buffer is transferred (not copied) to a module worker that lists the
directory and inflates entries one at a time on request. Only the model and the
textures it actually references are ever decompressed. Inflating a 30 MB texture set
on the main thread would freeze the progress bar for most of a second on a tablet. The
worker ends as soon as the model has loaded, and the original upload is what
persistence stores, so nothing large stays in memory twice. If a worker can't start,
the same code runs on the main thread.

## D-022 · Camera feel: inertia τ 0.3 s, fling gain 0.6, stop below 1°/s

At full gain a moderate flick (1200 px/s) coasted about 134°, which felt like losing
control of the camera. A gain of 0.6 gives about 80° for the same flick, which still
reads as momentum. The coast is cut once it drops below about 1°/s, where it is
invisible, instead of creeping for seconds. Drags orbit at 0.0065 rad/px, so a
full-width swipe on an 820 px tablet turns her about 300°.

## D-023 · Hair and skirt use the spring fallback (confirmed)

The attached model has 50 static rigid bodies and no joints, and you confirmed you have
no physics-enabled model to test with. M2 therefore builds the spring-chain fallback
from D-007 as the primary secondary-motion path. Bullet physics stays available for
models that ship joints, behind the physics toggle.

## D-024 · Layers speak in body angles; signs are checked by a probe, not by eye

Every life layer writes yaw, pitch and roll in body terms: yaw turns toward her left,
pitch looks up, and roll tilts the crown to her left. One helper,
`mmdBodyRotation`, turns those into MMD-space quaternions (yaw → −Y, pitch → +X,
roll → −Z, with the front at −Z). No layer deals with handedness. The test probe
reports each bone's world facing. The e2e suite checks the signs directly: with the
cursor at screen right, her head's forward vector must point to +X, her left.

## D-025 · The eyes aim at whatever the head hasn't covered yet

The design asked for a fixed split of gaze between the eyes and the head. Instead, the
eyes aim at the target minus the head's *current* turn (clamped to ±14°), and the head
springs toward its share. On a jump the eyes therefore take nearly all of it within
about 50 ms, then roll back toward centre as the head arrives. This is how the
vestibulo-ocular reflex works, and it gives "eyes lead, head follows" without hard
delays.

At rest the eyes keep 30 % of the yaw (soft-capped at 9°), so small looks are mostly
eyes with a little head. A finger or cursor is projected onto a plane facing the
camera, placed between her eyes and the lens. Its depth is chosen so the screen edge
reads as roughly a 40° look on any aspect ratio.

## D-026 · Weight shift: soft knees, contrapposto, head over the standing leg

With straight legs, any hip roll asks the standing leg to reach further than it can,
and the foot lifts (measured at about 0.05 units). The hips therefore sink by
0.2–0.6 % of her height during a shift. That gives IK slack, and the free knee bends
naturally. Feet stay within about 0.03 units of their spot.

The spine makes a small S-curve. 上半身 leans back toward the middle (−2.2°) and
上半身2 tilts the shoulders the other way (+2.6°), so her left shoulder drops as her
left hip rises. Her head ends up roughly over the standing leg, which is where a
balanced body puts it, rather than exactly on the centre line as DESIGN §7.4 first
said.

## D-027 · Spring fallback: fixed 120 Hz steps, damping relative to the head, rest-relative gravity

- **Integration.** Each strand segment's tip is a point mass on a spring toward where
  the animated skeleton puts it. It is integrated at a fixed 120 Hz with an
  accumulator, so 30, 60 and 120 fps all behave the same.
- **Damping.** Damping acts on velocity relative to the goal's own motion. A steadily
  turning head therefore carries the hair along instead of leaving it trailing.
- **Gravity.** Gravity is relative to the modelled rest. When the head tips, a strand
  keeps part of its rest angle to the vertical. Turning, and the rest pose itself,
  leave the hair exactly as modelled. Absolute gravity sagged sideways bangs by
  about 10° at rest.
- **Chain detection.** It skips 眉毛 and まつ毛, which match 毛, as well as IK,
  append-driven and physics-driven bones. Segments shorter than 0.4 % of her height
  (Aigis's `_BS` base bones) are carried but not simulated.

## D-028 · Bullet only when a model has dynamic bodies, decided before the load

The runtime needs its physics backend when it is created. We read just the PMX
rigid-body table, using the loader's section inventory plus a short walk of each
record, to count dynamic bodies before the full load. Bullet's script and WASM
(360 KB) are bundled, served from our own origin, and fetched only for such models.
Nothing is downloaded for Aigis.

- Bones under Bullet are excluded from the spring chains. Other hair chains still get
  springs.
- The *Hair and cloth motion* switch passes `physics: false` to the runtime and
  disables the springs.
- PMD models run on the loader's TypeScript runtime and get springs only.
- If Bullet fails to load, she still loads with springs, and the About sheet says why.

Aigis has no dynamic bodies. To prove the Bullet path, the e2e suite builds an
in-memory variant of her with the left-hand finger bodies switched to dynamic, and
checks that those bones move under physics and return when it is switched off.

## D-029 · Settings holds the switches; the model sheet holds the facts

Following DESIGN §9.3, *Remember* and *Forget* moved from the model sheet to a new
*Settings* sheet, next to the hair and cloth switch, whose choice persists. The model
sheet becomes "About this model": file facts, a "What she can do" list (each
behaviour with how it maps onto this rig, or why it's degraded), the detected hair
chains, credits and diagnostics.
