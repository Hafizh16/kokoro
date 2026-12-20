import { expect, test, type Page } from '@playwright/test';
import { hasPrivateModel, privateZip } from './fixtures';

// Chromium's fake microphone: a beeping test signal, granted without a prompt.
test.use({
  launchOptions: {
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  },
  permissions: ['microphone'],
});

async function open(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(() => window.__kokoro?.phase === 'empty');
}

async function upload(page: Page): Promise<void> {
  await page.setInputFiles('input[type=file]:not([webkitdirectory])', privateZip());
  await page.waitForFunction(() => window.__kokoro?.phase === 'ready', null, { timeout: 120_000 });
}

async function showTray(page: Page): Promise<void> {
  await page.mouse.click(40, 700);
}

test.describe('lip sync (M3)', () => {
  test.skip(!hasPrivateModel, 'needs private-models/aigis_p3r_v1_7.zip');

  test('the microphone moves her mouth, keeps its indicator up, and stops when hidden', async ({ page }) => {
    await open(page);
    await upload(page);
    await showTray(page);
    await page.getByRole('button', { name: 'Lip sync with your microphone' }).click();
    await page.waitForFunction(() => window.__kokoro?.mic() === 'live', null, { timeout: 10_000 });
    await expect(page.getByText('Your voice stays on this device')).toBeVisible();

    // Chromium's fake microphone beeps; follow a few seconds frame by frame.
    const trace = await page.evaluate(
      () =>
        new Promise<{ active: boolean; mouth: number }[]>((resolve) => {
          const rows: { active: boolean; mouth: number }[] = [];
          const t0 = performance.now();
          const step = (): void => {
            const s = window.__kokoro?.speech();
            const m = window.__kokoro?.face()?.morphs ?? {};
            if (s) rows.push({ active: s.active, mouth: Math.max(...['あ', 'い', 'う', 'え', 'お'].map((v) => m[v] ?? 0)) });
            if (performance.now() - t0 < 3500) requestAnimationFrame(step);
            else resolve(rows);
          };
          requestAnimationFrame(step);
        }),
    );
    expect(trace.some((r) => r.active)).toBe(true);
    expect(trace.some((r) => !r.active)).toBe(true);
    expect(Math.max(...trace.map((r) => r.mouth))).toBeGreaterThan(0.3);
    // The tray stays visible while the microphone is live.
    await page.waitForTimeout(1200);
    await expect(page.locator('.tray')).toHaveAttribute('data-hidden', 'false');
    await expect(page.getByRole('button', { name: 'Stop lip sync (microphone on)' })).toHaveAttribute('aria-pressed', 'true');

    // Leaving the tab turns it off.
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(await page.evaluate(() => window.__kokoro?.mic())).toBe('off');
    expect(await page.evaluate(() => window.__kokoro?.speech())).toBeNull();
  });
});

