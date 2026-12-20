# KOKORO

A companion that lives in your browser. Bring your own MMD model (`.pmx` or `.pmd`
plus its textures) and she stands in a warm little studio: relaxed, correctly coloured,
breathing, blinking, noticing you, reacting when you tap her, and talking along
with your voice.

It is built for tablets and phones first, and works with a mouse too.

**Everything stays on your device.** Models are read in the browser and never uploaded.
"Remember her on this device" keeps your upload in this browser's storage. You can turn
it off and forget her under *Settings*.

## Using it

1. Open the site and tap **Upload model**.
2. Choose a `.zip` of the model folder, or the loose files: the `.pmx` and its
   textures.
3. She appears in a few seconds. Then:
   - drag the background to orbit;
   - pinch to zoom (it drifts toward her face as you zoom in);
   - drag two fingers vertically to pan;
   - double-tap the background to reset the camera.

   Left alone, she breathes, blinks (sometimes twice), shifts her weight from leg to
   leg, and her eyes wander a little. Put a finger on the screen and she watches it:
   eyes first, then head, and for big moves her shoulders. She keeps watching while
   you orbit the camera. Lift your finger and her gaze lingers, then comes back to you.

   Tap her and she reacts, differently for her head, face, hands and body: pleased,
   surprised, shy, a small pout. She never does the same thing twice in a row, and a
   quick run of taps flusters her before she settles again.

   The tray at the bottom (tap the background to show it):

   - **Face** opens the expression panel, as does a long-press on her. Every morph is
     listed under its author's groups. Tap a name to see it, or slide to hold it while
     you look at her.
   - **Voice** turns on lip sync. Talk and her mouth follows, with rough vowel shapes,
     small nods and a blink at the end of a phrase. Your voice is analysed on the
     device and never recorded. The button stays visible and lit while the microphone
     is on, and it switches off when you leave the tab.
   - **Model** shows what she can do on this rig, and what had to be approximated.
   - **Settings** has *Hair and cloth motion* (real Bullet physics if the model has
     physics bodies, otherwise a light spring on its hair and ribbon bones) and
     *Remember her on this device*.

On a desktop you can also drop a zip or a folder onto the page. She follows the mouse
pointer. The mouse wheel zooms, double-click resets, **E** opens the expression panel
and **M** toggles the microphone.

Add `?debug` to the URL for a small overlay showing frame time, quality tier, draw
calls and rig facts.

## What it handles

- Zips with Shift-JIS, GBK, UTF-8 or CP437 file names. Names are detected per archive
  and normalised, so `初音ミク/テクスチャ/顔.png` matches what the PMX asks for.
- Texture references that are wrong:
  - wrong folder;
  - wrong case;
  - `\` instead of `/`;
  - converted to another format.

  The resolver tries, in order: exact, archive root, same name anywhere, then another
  extension. Missing textures are listed in a gentle notice.
- PNG, JPEG, BMP, TGA, `.spa`/`.sph`, and the built-in `toon01–10.bmp` ramps.
  Oversized textures are downscaled once.
- A zip inside a zip, and several models in one upload (a picker asks which).
- Clear messages for:
  - RAR, 7z and `.gz` archives;
  - password-protected zips;
  - motion-only uploads;
  - uploads with no model;
  - damaged files.

## Development

Requires Node 22 or later.

```sh
npm ci
npm run dev        # http://localhost:5173
npm run dev:lan    # HTTPS on your LAN, for testing on a tablet (accept the self-signed certificate)
npm run check      # type-check, lint, unit tests
npm run e2e        # Playwright smoke tests (builds first)
npm run build      # production build in dist/
```

The e2e tests that use a real model look for `private-models/aigis_p3r_v1_7.zip` and
skip themselves if it is absent. `private-models/` is git-ignored. Never commit a model
there or anywhere else.

## Deployment

Every push to `main` runs `npm run check` and the build, then publishes `dist/` to
GitHub Pages (`.github/workflows/deploy.yml`). The site is fully static.

In the repository's Settings → Pages, **Source** must be **GitHub Actions**. With
"Deploy from a branch", GitHub publishes the raw source instead of the build, and the
page is blank.

## Project documents

- [DESIGN.md](DESIGN.md): how it works, and why it looks and moves the way it does.
- [ROADMAP.md](ROADMAP.md): milestones M1–M4, with a tablet checklist for each.
- [DECISIONS.md](DECISIONS.md): every non-obvious choice, with its reasoning.

## Models and credits

KOKORO ships no models. Respect the licence of any model you load: most MMD models
forbid redistribution and ask for credit. The author's comment from the PMX file is
shown under *Model*.

Built with [three.js](https://threejs.org),
[@yohawing/three-mmd-loader](https://www.npmjs.com/package/@yohawing/three-mmd-loader),
[fflate](https://github.com/101arrowz/fflate) and the
[M PLUS 2](https://fonts.google.com/specimen/M+PLUS+2) typeface.
