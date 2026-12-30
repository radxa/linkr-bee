import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

// Use the plugin's shipped page bundle with an in-memory board and SSE peer.
const bundle = readFileSync(new URL('../../linkr-bee-opencode/dist/web-console.js', import.meta.url));

async function mountConsole(page) {
  await page.addInitScript(() => {
    window.EventSource = class extends EventTarget {
      constructor() {
        super();
        setTimeout(() => this.dispatchEvent(new Event('open')), 0);
      }
      close() {}
    };
  });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    switch (url.pathname) {
      case '/':
        return route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">' +
            '<div id="linkr-console"></div><script src="/console.js"></script>',
        });
      case '/console.js':
        return route.fulfill({ contentType: 'text/javascript', body: bundle });
      case '/state':
        return route.fulfill({ json: {
          connected: true, transport: 'ble', target: 'Linkr Bee X1.0', baud: 115200, cols: 80, rows: 24,
        } });
      case '/read':
        return route.fulfill({ json: {
          view: url.searchParams.get('view'), text: 'READY\r\n', bytes: 7, epoch: 'first',
        } });
      case '/resize':
        return route.fulfill({ json: { ok: true, applied: true } });
      default:
        return route.abort();
    }
  });
  await page.goto('/?t=layout');
  await expect(page.locator('.xterm-screen')).toContainText('READY');
  await expect(page.locator('.lbw-status')).toContainText('115200');
}

for (const touch of [true, false]) {
  test.describe(touch ? 'touch console' : 'desktop console', () => {
    test.use({ isMobile: touch, hasTouch: touch, colorScheme: touch ? 'dark' : 'light' });
    test('preserves the status, controls and terminal as the panel resizes', async ({ page }) => {
      await mountConsole(page);
      const buttons = page.locator('.lbw-bar button');
      await expect(buttons).toHaveCount(6);
      for (const width of touch ? [320, 390, 834] : [520, 960]) {
        await page.setViewportSize({ width, height: 520 });
        const controls = await page.locator('.lbw-status, .lbw-bar button').evaluateAll(elements =>
          elements.map(el => {
            const { x, right, width, height } = el.getBoundingClientRect();
            return { text: el.textContent, x, right, width, height, overflow: el.scrollWidth > el.clientWidth };
          }));
        for (const [index, control] of controls.entries()) {
          const label = `${width}px · ${control.text}`;
          expect(control.x, label).toBeGreaterThanOrEqual(0);
          expect(control.right, label).toBeLessThanOrEqual(width);
          expect(control.overflow, label).toBe(false);
          expect(control.width, label).toBeGreaterThanOrEqual(index === 0 ? 160 : touch ? 44 : 36);
          if (index) expect(control.height, label).toBeGreaterThanOrEqual(touch ? 44 : 36);
        }
        await expect(page.locator('.lbw-terminal')).toBeInViewport({ ratio: 1 });
      }
      await buttons.first().focus();
      await page.keyboard.press('Tab');
      await expect(buttons.nth(1)).toBeFocused();
      await expect(buttons.nth(1)).toHaveCSS('outline-style', 'solid');
      await page.keyboard.press('Enter');
      await expect(buttons.nth(1)).toHaveAttribute('aria-pressed', 'true');
    });
  });
}
