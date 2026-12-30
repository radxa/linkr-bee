import { test, expect } from "@playwright/test";

for (const [width, lang] of [[320, "en"], [338, "en"], [390, "zh"], [834, "en"], [1280, "zh"], [1440, "en"]]) {
  const touch = width < 1100;
  test.describe(`AI layout at ${width}px`, () => {
    test.use({ viewport: { width, height: 844 }, hasTouch: touch, isMobile: touch, reducedMotion: "reduce" });
    test.beforeEach(async ({ page }) => {
      await page.addInitScript((lang) => localStorage.setItem("linkr-lang", lang), lang);
      await page.goto("/?demo=board");
      await expect(page.locator("#boardLedStatus")).toContainText("001830");
    });

    test("settings share field edges and leave the last card clear of the footer", async ({ page }) => {
      await page.locator(touch ? '[data-settings-target="ai"]' : '[data-rail-target="ai"]').click();
      const scroll = page.locator(".agent-settings-scroll");
      await expect(scroll).toBeVisible();
      const fields = await page.locator("#agentSettingsFields .select-trigger:visible, #agentEndpoint, #agentApiKey, #agentModel").evaluateAll(
        (els) => els.map((el) => {
          const { x, width, height } = el.getBoundingClientRect();
          return { x, width, height };
        }),
      );
      expect(fields).toHaveLength(4);
      for (const field of fields) expect.soft(field).toEqual(fields[0]);
      expect(fields[0].height).toBeGreaterThanOrEqual(touch ? 44 : 36);
      const footer = page.locator(".agent-config-footer");
      const panel = await page.locator("#controlsPanel").boundingBox();
      const save = await page.locator("#agentSettingsSave").boundingBox();
      const inset = panel.y + panel.height - save.y - save.height;
      expect.soft(inset).toBeGreaterThanOrEqual(8);
      expect.soft(inset).toBeLessThanOrEqual(16);
      await page.locator("#agentBindingCard > summary").click();
      await page.locator("#agentPrivacyCard > summary").click();
      await scroll.evaluate((el) => { el.scrollTop = el.scrollHeight; });
      const last = await page.locator("#agentPrivacyCard").boundingBox();
      expect.soft(last.y + last.height).toBeLessThanOrEqual((await footer.boundingBox()).y - 8);
      expect.soft(await page.locator("#agentSettingsSave").boundingBox()).toEqual(save);
      const overflow = await scroll.locator("button:visible, .btn-grid, .field").evaluateAll(
        (els) => els.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.id || el.className),
      );
      expect.soft(overflow).toEqual([]);
    });

    test("assistant header, device summary, transcript and composer share both edges", async ({ page }) => {
      if (touch) await page.locator("#drawerClose").click();
      await page.locator("#agentButton").click();
      const input = page.locator("#agentQuestion");
      await expect(input).toBeVisible();
      // The widest mode displays both its name and an expiry countdown.
      const mode = page.locator("#agentModeButton");
      await mode.click();
      const menu = page.locator("#agentModePicker");
      await expect(menu).toHaveCSS("background-color", /^rgb\(/);
      if (width <= 390) {
        const menuBox = await menu.boundingBox();
        expect(menuBox.x).toBeCloseTo((await input.boundingBox()).x, 0);
        expect(menuBox.x + menuBox.width).toBeCloseTo(width - menuBox.x, 0);
      }
      await page.locator('[name="agentMode"][value="full-auto"]').locator("..").click();
      await expect(page.locator("#agentActiveMode")).toHaveText("Full Auto");
      await expect(page.locator("#agentModeCountdown")).not.toBeEmpty();
      const picker = await mode.boundingBox();
      const toggle = await page.locator("#agentToggleTerminal").boundingBox();
      const label = await page.locator("#agentActiveMode").boundingBox();
      expect.soft(picker.height).toBe(toggle.height);
      expect.soft(label.x + label.width).toBeLessThanOrEqual(picker.x + picker.width - 3);
      expect.soft(picker.x + picker.width).toBeLessThanOrEqual(toggle.x - 3);
      const box = await input.boundingBox();
      const send = await page.locator("#agentAsk").boundingBox();
      expect.soft(send.y + send.height).toBeCloseTo(box.y + box.height, 0);
      const edges = await page.locator(".agent-header, #agentConsole, #agentHistory, #agentMessages").evaluateAll(
        (els) => els.map((el) => {
          const { left, right } = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          return [left + parseFloat(style.paddingLeft), right - parseFloat(style.paddingRight)];
        }),
      );
      for (const [left, right] of edges) {
        expect.soft(left).toBeCloseTo(box.x, 0);
        expect.soft(right).toBeCloseTo(send.x + send.width, 0);
      }
      await page.locator("#agentHistory > summary").click();
      expect.soft(await page.locator("#agentHistory").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    });
  });
}
