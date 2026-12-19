import { expect, test, type Page } from '@playwright/test';
import { encryptedZip, hasPrivateModel, motionOnly, noModelZip, privateZip, rarPayload, shiftJisRepack, twoModels, type Payload } from './fixtures';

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
    await page.getByRole('button', { name: 'Model' }).click();
    await page.getByRole('button', { name: 'Forget her on this device' }).click();
    await expect(page.locator('.toast', { hasText: 'Forgotten' })).toBeVisible();
    await page.reload();
    await page.waitForFunction(() => window.__kokoro?.phase === 'empty', null, { timeout: 60_000 });
  });
});
