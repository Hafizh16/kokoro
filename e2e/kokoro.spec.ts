import { expect, test, type Page } from '@playwright/test';
import { encryptedZip, hasPrivateModel, LEFT_FINGER_BONES, motionOnly, noModelZip, physicsVariant, privateZip, rarPayload, shiftJisRepack, twoModels, type Payload } from './fixtures';

const FILE_INPUT = 'input[type=file]:not([webkitdirectory])';

async function open(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(() => window.__kokoro?.phase === 'empty');
}

async function upload(page: Page, payload: Payload): Promise<void> {
  await page.setInputFiles(FILE_INPUT, payload);
  await page.waitForFunction(() => window.__kokoro?.phase !== 'loading', null, { timeout: 120_000 });
}

async function probe(page: Page) {
  return page.evaluate(() => {
    const k = window.__kokoro;
    if (!k) throw new Error('probe missing');
    return { phase: k.phase, errorCode: k.errorCode, modelPath: k.modelPath, textures: k.textures, driver: k.driver, stanceBones: k.stanceBones, restored: k.restored, loadMs: k.loadMs };
  });
}

/**
 * Colour statistics over the character's pixels (opaque pixels of the transparent
 * canvas). A washed-out pipeline (double sRGB, tone mapping, over-bright ambient)
 * drains saturation, so these are the numbers that catch it.
 */
async function colourStats(page: Page) {
  return page.evaluate(async () => {
    const k = window.__kokoro;
    if (!k) throw new Error('probe missing');
    const img = new Image();
    img.src = k.snapshot();
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('no 2d');
    ctx.drawImage(img, 0, 0);
    const { data } = ctx.getImageData(0, 0, img.width, img.height);
    let total = 0;
    let yellow = 0;
    let red = 0;
    const sats: number[] = [];
    for (let i = 0; i < data.length; i += 4) {
      if ((data[i + 3] ?? 0) < 250) continue;
      const r = (data[i] ?? 0) / 255;
      const g = (data[i + 1] ?? 0) / 255;
      const b = (data[i + 2] ?? 0) / 255;
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const l = (max + min) / 2;
      const d = max - min;
      const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
      let h = 0;
      if (d > 0) {
        if (max === r) h = 60 * (((g - b) / d) % 6);
        else if (max === g) h = 60 * ((b - r) / d + 2);
        else h = 60 * ((r - g) / d + 4);
      }
      if (h < 0) h += 360;
      total++;
      sats.push(s);
      if (h >= 38 && h <= 62 && s > 0.45 && l > 0.35 && l < 0.85) yellow++;
      if ((h < 12 || h > 345) && s > 0.45 && l > 0.2 && l < 0.7) red++;
    }
    sats.sort((x, y) => x - y);
    return { total, yellow: yellow / total, red: red / total, p90Saturation: sats[Math.floor(sats.length * 0.9)] ?? 0 };
  });
}

test.describe('uploads that should fail kindly', () => {
  const cases: [string, () => Payload, string, RegExp][] = [
    ['RAR archive', rarPayload, 'ARCHIVE_RAR', /RAR archive/],
    ['motion file only', motionOnly, 'MOTION_ONLY', /motion file/],
    ['zip without a model', noModelZip, 'NO_MODEL', /2 images, 1 text file/],
    ['password-protected zip', encryptedZip, 'ZIP_ENCRYPTED', /password-protected/],
  ];
  for (const [label, payload, code, copy] of cases) {
    test(label, async ({ page }) => {
      await open(page);
      await upload(page, payload());
      expect(await probe(page)).toMatchObject({ phase: 'error', errorCode: code });
      const card = page.locator(`.card--error[data-code="${code}"]`);
      await expect(card).toBeVisible();
      await expect(card).toContainText(copy);
      await expect(card.getByRole('button', { name: 'Choose another file' })).toBeVisible();
    });
  }
});

test.describe('the attached model', () => {
  test.skip(!hasPrivateModel, 'private-models/aigis_p3r_v1_7.zip is not present');

  test('loads with every texture, relaxed stance and true colours', async ({ page }) => {
    await page.setViewportSize({ width: 820, height: 1180 });
    await open(page);
    await upload(page, privateZip());
    const state = await probe(page);
    expect(state).toMatchObject({ phase: 'ready', errorCode: null, driver: 'host-rig', modelPath: 'Aigis (P3R) V1.7.pmx' });
    expect(state.textures?.missing).toEqual([]);
    expect(state.textures?.resolved).toBe(6);
    expect(state.stanceBones).toBeGreaterThan(20);
    await expect(page.locator('.toast--warn')).toHaveCount(0);

    await page.waitForTimeout(1200);
    const colours = await colourStats(page);
    // Measured at this viewport on the correct pipeline: yellow 0.118, red 0.027,
    // p90 saturation 0.875. A washed-out render loses saturation first.
    expect(colours.total).toBeGreaterThan(60_000);
    expect(colours.yellow).toBeGreaterThan(0.07);
    expect(colours.red).toBeGreaterThan(0.015);
    expect(colours.p90Saturation).toBeGreaterThan(0.65);
  });

  test('a Shift-JIS repack with wrong texture paths still finds every texture', async ({ page }) => {
    await open(page);
    await upload(page, shiftJisRepack());
    const state = await probe(page);
    expect(state).toMatchObject({ phase: 'ready', modelPath: 'アイギス/モデル.pmx' });
    expect(state.textures?.missing).toEqual([]);
    expect(state.textures?.byRung.basename).toBe(6);
  });

  test('two models in one zip open the picker', async ({ page }) => {
    await open(page);
    await page.setInputFiles(FILE_INPUT, twoModels());
    const sheet = page.getByRole('dialog', { name: 'Which model?' });
    await expect(sheet).toBeVisible({ timeout: 60_000 });
    await expect(sheet.locator('.picker__row')).toHaveCount(2);
    await expect(sheet).toContainText('probably an outfit variant');
    await sheet.locator('.picker__row').filter({ has: page.locator('.picker__path', { hasText: /casual\.pmx$/ }) }).click();
    await page.waitForFunction(() => window.__kokoro?.phase === 'ready', null, { timeout: 120_000 });
    expect((await probe(page)).modelPath).toBe('Aigis (P3R) V1.7 casual.pmx');
  });

  test('camera: background drags orbit, drags on her do not, double-tap resets', async ({ page }) => {
    await page.setViewportSize({ width: 820, height: 1180 });
    await open(page);
    await upload(page, privateZip());
    await page.waitForTimeout(800);
    const camera = () => page.evaluate(() => window.__kokoro?.camera());
    const drag = async (x: number, y: number) => {
      await page.mouse.move(x, y);
      await page.mouse.down();
      for (let i = 1; i <= 8; i++) await page.mouse.move(x + i * 20, y);
      await page.mouse.up();
      await page.waitForTimeout(700);
    };

    await drag(410, 430);
    expect((await camera())?.moved).toBe(false);

    await drag(60, 640);
    const orbited = await camera();
    expect(orbited?.moved).toBe(true);
    expect(Math.abs(orbited?.yaw ?? 0)).toBeGreaterThan(0.5);

    await page.mouse.dblclick(60, 1000);
    await page.waitForTimeout(1000);
    const reset = await camera();
    expect(reset?.moved).toBe(false);
    expect(reset?.yaw ?? 1).toBeCloseTo(0, 3);
  });

  test('remembers her across a reload, and forgets on request', async ({ page }) => {
    await open(page);
    await upload(page, privateZip());
    await page.waitForFunction(() => window.__kokoro?.remembered === true, null, { timeout: 30_000 });
    await page.reload();
    await page.waitForFunction(() => window.__kokoro?.phase === 'ready', null, { timeout: 120_000 });
    expect(await probe(page)).toMatchObject({ phase: 'ready', restored: true });

    await page.mouse.click(40, 700);
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('button', { name: 'Forget her on this device' }).click();
    await expect(page.locator('.toast', { hasText: 'Forgotten' })).toBeVisible();
    await page.reload();
    await page.waitForFunction(() => window.__kokoro?.phase === 'empty', null, { timeout: 60_000 });
  });
});

type Vec = [number, number, number];

async function bone(page: Page, channel: string): Promise<{ position: Vec; forward: Vec }> {
  const b = await page.evaluate((c) => window.__kokoro?.bone(c) ?? null, channel);
  if (!b) throw new Error(`no bone ${channel}`);
  return b;
}

async function life(page: Page) {
  const l = await page.evaluate(() => window.__kokoro?.life() ?? null);
  if (!l) throw new Error('no life probe');
  return l;
}

async function showTray(page: Page): Promise<void> {
  // A tap on the background brings the tray back.
  await page.mouse.click(40, 700);
}

test.describe('she is alive (M2)', () => {
  test.skip(!hasPrivateModel, 'needs private-models/aigis_p3r_v1_7.zip');

  test('idles: blinks, breathes, and shifts her weight with planted feet', async ({ page }) => {
    await open(page);
    await upload(page, privateZip());
    const first = await life(page);
    expect(first.capabilities).toMatchObject({ blink: 'blink', eyes: 'both', head: true, neck: true, breathing: true, weightShift: 'ik', secondaryChains: 9 });
    expect(first.engine).toBe('none');
    expect(first.breathBpm).toBeGreaterThan(10);
    expect(first.breathBpm).toBeLessThan(18);
    await page.waitForFunction(() => (window.__kokoro?.life()?.blinks ?? 0) >= 1, null, { timeout: 12_000 });

    const before = { l: await bone(page, 'ankleL'), r: await bone(page, 'ankleR'), c: await bone(page, 'center'), side: (await life(page)).side };
    await page.evaluate(() => window.__kokoro?.shiftWeight());
    await page.waitForTimeout(2600);
    const after = { l: await bone(page, 'ankleL'), r: await bone(page, 'ankleR'), c: await bone(page, 'center'), side: (await life(page)).side };
    // The hips travel…
    expect(Math.abs(after.c.position[0] - before.c.position[0])).toBeGreaterThan(0.1);
    expect(Math.sign(after.side)).not.toBe(Math.sign(before.side) || 2);
    // …while the feet stay put (well under 1 % of her height).
    for (const k of ['l', 'r'] as const) {
      expect(Math.abs(after[k].position[0] - before[k].position[0])).toBeLessThan(0.05);
      expect(Math.abs(after[k].position[2] - before[k].position[2])).toBeLessThan(0.05);
      expect(Math.abs(after[k].position[1] - before[k].position[1])).toBeLessThan(0.1);
    }
  });

  test('follows the cursor eyes-first, within natural limits, and drifts back on release', async ({ page }) => {
    await open(page);
    await upload(page, privateZip());
    await page.waitForTimeout(500);

    // Sample every frame in the page, so the check is about simulated time, not about
    // how fast SwiftShader draws.
    const trace = await page.evaluate(
      () =>
        new Promise<{ eye: number; head: number }[]>((resolve) => {
          const canvas = document.querySelector('canvas');
          if (!canvas) throw new Error('no canvas');
          const rect = canvas.getBoundingClientRect();
          canvas.dispatchEvent(new PointerEvent('pointermove', { clientX: rect.left + 1000, clientY: rect.top + 380, pointerType: 'mouse', bubbles: true }));
          const samples: { eye: number; head: number }[] = [];
          const started = performance.now();
          const tick = (): void => {
            const look = window.__kokoro?.life()?.look;
            if (look) samples.push({ eye: look.eyeYaw, head: look.headYaw + look.neckYaw });
            if (performance.now() - started < 1500) requestAnimationFrame(tick);
            else resolve(samples);
          };
          requestAnimationFrame(tick);
        }),
    );
    expect((await life(page)).attention).toBe('pointer');
    const eyePeak = Math.max(...trace.map((s) => s.eye));
    const headFinal = trace.at(-1)?.head ?? 0;
    const eyesThere = trace.findIndex((s) => s.eye >= eyePeak * 0.8);
    const headThere = trace.findIndex((s) => s.head >= headFinal * 0.8);
    expect(eyePeak).toBeGreaterThan(4);
    expect(headFinal).toBeGreaterThan(8);
    expect(eyesThere).toBeLessThan(headThere);

    await page.mouse.move(1000, 380);
    await page.waitForTimeout(600);
    const right = await bone(page, 'head');
    // Screen right is her left (+X), and she has turned toward it.
    expect(right.forward[0]).toBeGreaterThan(0.25);
    const settled = await life(page);
    expect(settled.look.bodyYaw).toBeGreaterThan(0);

    // Far corner: soft limits hold.
    await page.mouse.move(2, 2);
    await page.waitForTimeout(1200);
    const corner = await life(page);
    expect(Math.abs(corner.look.headYaw + corner.look.neckYaw)).toBeLessThanOrEqual(42.01);
    expect(corner.look.headPitch + corner.look.neckPitch).toBeLessThanOrEqual(24.01);
    expect(Math.abs(corner.look.eyeYaw)).toBeLessThanOrEqual(14.01);

    await page.mouse.move(30, 400);
    await page.waitForTimeout(1200);
    expect((await bone(page, 'head')).forward[0]).toBeLessThan(-0.25);

    await page.locator('canvas').dispatchEvent('pointerleave', { pointerType: 'mouse' });
    expect((await life(page)).attention).toBe('linger');
    await page.waitForFunction(() => window.__kokoro?.life()?.attention === 'camera', null, { timeout: 5000 });
    await page.waitForTimeout(800);
    expect(Math.abs((await bone(page, 'head')).forward[0])).toBeLessThan(0.12);
  });

  test('Settings switches hair motion off and on, and remembers the choice', async ({ page }) => {
    await open(page);
    await upload(page, privateZip());
    expect((await life(page)).springs).toBeGreaterThan(8);
    await showTray(page);
    await page.getByRole('button', { name: 'Settings' }).click();
    const sheet = page.getByRole('dialog', { name: 'Settings' });
    await expect(sheet.getByText('Spring motion on 9 hair and ribbon chains.')).toBeVisible();
    await sheet.getByText('Hair and cloth motion').click();
    expect((await life(page)).physics).toBe(false);
    expect(await page.evaluate(() => localStorage.getItem('kokoro.physics'))).toBe('off');
    await sheet.getByText('Hair and cloth motion').click();
    expect((await life(page)).physics).toBe(true);
  });

  test('About this model says what she can do', async ({ page }) => {
    await open(page);
    await upload(page, privateZip());
    await showTray(page);
    await page.getByRole('button', { name: 'Model' }).click();
    const sheet = page.getByRole('dialog');
    await expect(sheet.getByRole('heading', { name: 'What she can do' })).toBeVisible();
    await expect(sheet.getByText('Uses the まばたき morph.')).toBeVisible();
    await expect(sheet.getByText('Leg IK keeps her feet planted.')).toBeVisible();
    await expect(sheet.getByText('Hair and ribbon chains (9)')).toBeVisible();
  });

  test('models with physics bodies get Bullet, and the switch turns it off', async ({ page }) => {
    await open(page);
    await upload(page, physicsVariant());
    expect((await probe(page)).phase).toBe('ready');
    expect((await life(page)).engine).toBe('bullet');
    const finger = String(LEFT_FINGER_BONES[1]);
    await page.waitForTimeout(1500);
    const simulated = await bone(page, finger);
    await showTray(page);
    await page.getByRole('button', { name: 'Settings' }).click();
    await expect(page.getByText(/Real physics on \d+ bodies/)).toBeVisible();
    await page.getByRole('dialog', { name: 'Settings' }).getByText('Hair and cloth motion').click();
    await page.waitForTimeout(600);
    const animated = await bone(page, finger);
    const turn = Math.acos(Math.min(1, simulated.forward.reduce((s, v, i) => s + v * (animated.forward[i] ?? 0), 0)));
    const moved = Math.hypot(...simulated.position.map((v, i) => v - (animated.position[i] ?? 0)));
    // Physics carried the finger away from where the skeleton alone puts it.
    expect(Math.max(turn, moved)).toBeGreaterThan(0.5);
  });
});

async function face(page: Page) {
  const f = await page.evaluate(() => window.__kokoro?.face() ?? null);
  if (!f) throw new Error('no face probe');
  return f;
}

/** Screen points on her, from bone projections: face, crown, a hand, the chest. */
async function spots(page: Page): Promise<Record<'face' | 'crown' | 'hand' | 'chest', [number, number]>> {
  return page.evaluate(() => {
    const k = window.__kokoro;
    const eyes = k?.project('eyes');
    const head = k?.project('head');
    const wrist = k?.project('wristL');
    const elbow = k?.project('elbowL');
    const chest = k?.project('upperBody2') ?? k?.project('upperBody');
    if (!eyes || !head || !wrist || !elbow || !chest) throw new Error('projection failed');
    const d = head[1] - eyes[1];
    // A little past the wrist joint, toward the fingers.
    const hand: [number, number] = [wrist[0] + (wrist[0] - elbow[0]) * 0.2, wrist[1] + (wrist[1] - elbow[1]) * 0.2];
    return {
      face: [eyes[0], eyes[1] + d * 0.45],
      crown: [eyes[0], eyes[1] - d * 1.1],
      hand,
      chest: [chest[0], chest[1] - d * 0.5],
    };
  });
}

test.describe('she responds (M3)', () => {
  test.skip(!hasPrivateModel, 'needs private-models/aigis_p3r_v1_7.zip');

  test('taps get gentle reactions by region; three quick taps fluster her, then she settles', async ({ page }) => {
    await open(page);
    await upload(page, privateZip());
    await page.waitForTimeout(500);
    const at = await spots(page);
    const seen: string[] = [];
    for (const [name, region] of [['face', 'face'], ['crown', 'head'], ['hand', 'hand']] as const) {
      await page.mouse.click(...at[name]);
      const f = await face(page);
      expect(f.lastTap?.region, JSON.stringify(f.lastTap)).toBe(region);
      expect(f.lastTap?.reaction).not.toBeNull();
      expect(f.active).not.toBeNull();
      seen.push(f.lastTap?.reaction ?? '');
      await page.waitForTimeout(700);
    }
    // Never the same twice in a row, and the third quick tap flusters her.
    expect(seen[0]).not.toBe(seen[1]);
    expect(seen[2]).toBe('flustered');
    // She settles back to her idle face.
    await page.waitForFunction(() => window.__kokoro?.face()?.active === null, null, { timeout: 8000 });
    await page.waitForTimeout(400);
    const calm = await face(page);
    for (const name of ['笑い', 'にこり', 'ω', '困る', 'あ']) expect(calm.morphs[name] ?? 0).toBeLessThan(0.05);
    // A body tap is still a reaction, never anything more.
    await page.mouse.click(...at.chest);
    expect((await face(page)).lastTap?.region).toBe('body');
  });

  test('long-press opens Expressions: grouped, previews, holds, and lets go', async ({ page }) => {
    await open(page);
    await upload(page, privateZip());
    await page.waitForTimeout(400);
    const at = await spots(page);
    await page.mouse.move(...at.chest);
    await page.mouse.down();
    await page.waitForTimeout(700);
    await page.mouse.up();
    const sheet = page.getByRole('dialog', { name: 'Expressions' });
    await expect(sheet).toBeVisible();
    expect(await face(page).then((f) => f.lastTap)).toBeNull();
    for (const [title, n] of [['Eyebrows', 18], ['Eyes', 6], ['Mouth', 9], ['Other', 1]] as const) {
      await expect(sheet.locator('.expr-group__title', { hasText: title })).toContainText(String(n));
    }

    // Tap a name: it plays briefly and pauses blinking while the eyes are busy.
    await sheet.getByRole('button', { name: 'Preview 笑い' }).click();
    await page.waitForTimeout(400);
    let f = await face(page);
    expect(f.morphs['笑い'] ?? 0).toBeGreaterThan(0.6);
    expect(f.blinkSuspended).toBe(true);
    await page.waitForTimeout(1800);
    expect((await face(page)).morphs['笑い'] ?? 0).toBeLessThan(0.05);

    // Slide to hold; it stays after the sheet closes, and the slider remembers.
    await sheet.getByRole('slider', { name: 'Hold ウィンク', exact: true }).fill('70');
    await page.waitForTimeout(600);
    f = await face(page);
    expect(f.pinned).toEqual(['ウィンク']);
    expect(f.morphs['ウィンク']).toBeCloseTo(0.7, 1);
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    await page.waitForTimeout(300);
    expect((await face(page)).morphs['ウィンク']).toBeCloseTo(0.7, 1);
    await page.keyboard.press('e');
    await expect(sheet.getByRole('slider', { name: 'Hold ウィンク', exact: true })).toHaveValue('70');

    // Search narrows the list; the canvas stays live beside the sheet.
    await sheet.getByRole('searchbox', { name: 'Search expressions' }).fill('trouble');
    await expect(sheet.locator('.expr:not([hidden])')).toHaveCount(3);
    await sheet.getByRole('searchbox', { name: 'Search expressions' }).fill('');
    await page.mouse.click(...at.face);
    expect((await face(page)).lastTap?.region).toBe('face');

    await sheet.getByRole('button', { name: 'Clear all' }).click();
    await page.waitForTimeout(900);
    f = await face(page);
    expect(f.pinned).toEqual([]);
    expect(f.morphs['ウィンク'] ?? 0).toBeLessThan(0.02);
    await expect(sheet.getByRole('button', { name: 'Clear all' })).toBeDisabled();
  });
});

test.describe('lip sync without permission', () => {
  test.skip(!hasPrivateModel, 'needs private-models/aigis_p3r_v1_7.zip');

  test('a refused microphone says how to allow it', async ({ page }) => {
    await open(page);
    await upload(page, privateZip());
    await page.keyboard.press('m');
    await expect(page.getByText(/Microphone access is blocked|No microphone found/)).toBeVisible();
    expect(await page.evaluate(() => window.__kokoro?.mic())).toBe('off');
  });
});
