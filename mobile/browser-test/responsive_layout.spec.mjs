import { test, expect } from "@playwright/test";

for (const [width, touch] of [[320, true], [834, true], [1280, false]]) {
  test.describe(`settings at ${width}px`, () => {
    test.use({ viewport: { width, height: 800 }, hasTouch: touch, isMobile: touch, reducedMotion: "reduce" });

    test("switching sections resets the shared scroll and keeps fields aligned", async ({ page }) => {
      await page.addInitScript(() => localStorage.setItem("linkr-lang", "en"));
      await page.goto("/?demo=board");
      const controls = page.locator("#controlsPanel");
      const box = (selector) => page.locator(selector).boundingBox();
      const switchTo = async (name) => {
        await page.locator(`[${touch ? "data-settings-target" : "data-rail-target"}="${name}"]`).click();
        await expect(controls).toHaveAttribute("data-settings-active", name);
        await expect.poll(() => controls.evaluate((el) => el.scrollTop)).toBe(0);
      };
      await expect(page.locator("#boardLedStatus")).toContainText("001830");
      const title = await box("#boardLedCard > .card-title");
      const toggleButton = await box("#boardLedCard .card-toggle");
      expect(toggleButton.width).toBeGreaterThanOrEqual(44);
      expect(toggleButton.height).toBeGreaterThanOrEqual(44);
      expect(toggleButton.y).toBeGreaterThanOrEqual(title.y);
      expect(toggleButton.y + toggleButton.height).toBeLessThanOrEqual(title.y + title.height);
      const pulse = await box("#boardOptoPulse");
      const duration = await box("#boardOptoPulseMs");
      expect(pulse.y + pulse.height).toBeCloseTo(duration.y + duration.height, 0);
      await controls.evaluate((el) => { el.scrollTop = el.scrollHeight; });
      expect(await controls.evaluate((el) => el.scrollTop)).toBeGreaterThan(100);
      await switchTo("connection");
      const actionHeights = await page.locator(".btn-grid:has(> #switchDeviceButton) > button:visible")
        .evaluateAll((buttons) => buttons.map((button) => button.offsetHeight));
      expect(actionHeights).toEqual(Array(6).fill(touch ? 44 : 36));
      const diagnostics = await box("#diagnosticsPanel");
      const summary = await box("#diagnosticsPanel > summary");
      expect(summary.x - diagnostics.x).toBeLessThanOrEqual(2);
      expect(diagnostics.width - summary.width).toBeLessThanOrEqual(4);
      await switchTo("terminal");
      const check = await box("#localEchoInput");
      expect(check.width).toBe(check.height);
      await switchTo("network");
      const password = await box("#wifiPasswordInput");
      const toggle = await box("#wifiPasswordToggle");
      const ssid = await box("#wifiSsidInput");
      expect(toggle.x + toggle.width).toBeCloseTo(ssid.x + ssid.width, 0);
      expect(toggle.height).toBe(password.height);
      expect(password.height).toBe(touch ? 44 : 36);
      await switchTo("about");
      const row = page.locator(".about-component").first();
      const license = await row.locator(".about-license, .about-license-link").boundingBox();
      const version = await row.locator(".about-version").boundingBox();
      expect(license.y + license.height / 2).toBeCloseTo(version.y + version.height / 2, 0);
    });
  });
}

async function openBoard(page, width, height) {
  await page.setViewportSize({ width, height });
  await page.goto("/?demo=board");
  await page.waitForSelector("#terminalCard");
  await page.waitForTimeout(250);
}

async function metrics(page) {
  return page.evaluate(() => {
    const rect = (element) => {
      const box = element.getBoundingClientRect();
      return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height };
    };
    const tabs = [...document.querySelectorAll(".settings-tab")].filter((tab) => !tab.hidden && getComputedStyle(tab).display !== "none" && tab.getClientRects().length > 0);
    const tabBox = document.querySelector(".settings-tabs");
    const keyScroll = document.querySelector(".terminal-key-scroll");
    const keys = keyScroll ? [...keyScroll.querySelectorAll("button")].filter((key) => getComputedStyle(key).display !== "none") : [];
    return {
      pageOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      tabs: tabs.map((tab) => ({ ...rect(tab), label: tab.textContent.trim(), textOverflow: tab.scrollWidth > tab.clientWidth + 1 })),
      tabBox: tabBox && !tabBox.hidden ? { ...rect(tabBox), rows: new Set(tabs.map((tab) => Math.round(tab.getBoundingClientRect().top))).size } : null,
      deviceName: (() => {
        const element = document.querySelector(".device-name");
        return element ? { display: getComputedStyle(element).display, text: element.textContent.trim(), ...rect(element) } : null;
      })(),
      keyScroll: keyScroll ? { ...rect(keyScroll), clientWidth: keyScroll.clientWidth, scrollWidth: keyScroll.scrollWidth } : null,
      keys: keys.map((key) => ({ ...rect(key), label: key.textContent.trim() || key.getAttribute("aria-label") })),
    };
  });
}

for (const width of [320, 360, 390]) {
  test(`phone ${width} keeps every favourite key and all six tabs fully visible`, async ({ page }) => {
    await openBoard(page, width, 844);
    const result = await metrics(page);
    expect(result.pageOverflow).toBe(false);
    expect(result.keyScroll).not.toBeNull();
    expect(result.keys.length).toBeGreaterThanOrEqual(8);
    for (const key of result.keys) {
      expect(key.left).toBeGreaterThanOrEqual(result.keyScroll.left - 1);
      expect(key.right).toBeLessThanOrEqual(result.keyScroll.right + 1);
      expect(key.bottom).toBeLessThanOrEqual(result.keyScroll.bottom + 1);
    }
    expect(result.keyScroll.scrollWidth).toBeLessThanOrEqual(result.keyScroll.clientWidth + 1);
    expect(result.tabBox?.rows).toBe(1);
    for (const tab of result.tabs) {
      expect(tab.textOverflow, tab.label).toBe(false);
      expect(tab.width).toBeGreaterThanOrEqual(44);
    }
    expect(result.tabs.length).toBe(6);
    expect(result.tabs.at(-1).right).toBeLessThanOrEqual(result.tabBox.right + 1);
    expect(result.deviceName?.display).toBe("none");
    expect(await page.locator("#compactDevice").isVisible()).toBe(true);
    expect(await page.locator("#compactDevice").textContent()).toContain("Linkr Bee");
  });
}

for (const width of [601, 768, 834, 900]) {
  test(`tablet ${width} keeps labelled tabs and the device name without overflowing`, async ({ page }) => {
    await openBoard(page, width, 1000);
    const result = await metrics(page);
    expect(result.pageOverflow).toBe(false);
    expect(result.tabs.length).toBe(6);
    expect(result.tabBox?.rows).toBe(2);
    for (const tab of result.tabs) {
      expect(tab.textOverflow, tab.label).toBe(false);
      expect(tab.width).toBeGreaterThanOrEqual(44);
    }
    expect(result.tabs.find((tab) => tab.label === "AI").right).toBeLessThanOrEqual(result.tabBox.right + 1);
    expect(result.deviceName?.display).not.toBe("none");
    expect(result.deviceName?.text).toContain("Linkr Bee");
    expect(result.keyScroll?.scrollWidth).toBeLessThanOrEqual((result.keyScroll?.clientWidth ?? 0) + 1);
  });
}

test("desktop 1440 shows the rail and hides the duplicate tab titlebar", async ({ browser }) => {
  /* The default project context is a touch phone; a 1440px viewport there is
   * still a coarse-pointer drawer layout. Use a real pointer desktop context. */
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false });
  const page = await context.newPage();
  await page.goto("/?demo=board");
  await page.waitForSelector("#terminalCard");
  await page.waitForTimeout(250);
  const result = await metrics(page);
  expect(result.pageOverflow).toBe(false);
  expect(await page.locator(".settings-tabs").isVisible()).toBe(false);
  expect(await page.locator(".rail-btn:visible").count()).toBeGreaterThan(0);
  expect(result.tabs.length).toBe(0);
  expect(result.deviceName?.display).not.toBe("none");
  await context.close();
});

test("desktop keeps the rail visible while the terminal AI assistant is open", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false });
  const page = await context.newPage();
  await page.goto("/?demo=board");
  await page.waitForSelector("#agentButton");
  await page.locator("#agentButton").click();
  await expect(page.locator("html")).toHaveClass(/agent-mode/);
  await expect(page.locator(".rail")).toBeVisible();
  await expect(page.locator("#agentPanel")).toBeVisible();
  await context.close();
});

test("desktop 1440 keeps the compact container query on a narrow assistant pane", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false });
  const page = await context.newPage();
  await page.goto("/?demo=board");
  await page.waitForSelector("#agentButton");
  await page.locator("#agentButton").click();
  await expect(page.locator("#agentPanel")).toBeVisible();
  /* The panel is measured after the split settles, so wait for the narrow
   * class instead of reading it in the same frame the panel becomes visible. */
  await expect(page.locator("#agentPanel")).toHaveClass(/agent-narrow/);
  const compact = await page.locator("#agentPanel").evaluate((panel) => ({
    narrow: panel.classList.contains("agent-narrow"),
    container: getComputedStyle(panel.querySelector(".agent-heading")).containerType,
    overflow: panel.scrollWidth <= panel.clientWidth + 1,
  }));
  expect(compact).toEqual({ narrow: true, container: "inline-size", overflow: true });
  await context.close();
});

test("settings tabs navigate by keyboard and skip unavailable sections", async ({ page }) => {
  await openBoard(page, 390, 844);
  const tab = name => page.locator(`.settings-tab[data-settings-target="${name}"]`);
  const check = async name => {
    const selected = tab(name);
    await expect(selected).toBeFocused();
    await expect(selected).toHaveAttribute("aria-selected", "true");
    await expect(page.locator('.settings-tab[tabindex="0"]')).toHaveCount(1);
    const panel = page.locator('[role="tabpanel"]:visible');
    await expect(panel).toHaveCount(1);
    await expect(panel).toHaveAttribute("aria-labelledby", await selected.getAttribute("id"));
    await expect(selected).toHaveAttribute("aria-controls", await panel.getAttribute("id"));
  };
  await tab("board").focus();
  await tab("network").evaluate(button => { button.hidden = true; });
  await page.keyboard.press("ArrowLeft");
  await check("terminal");
  await page.keyboard.press("ArrowRight");
  await check("board");
  await page.keyboard.press("End");
  await check("about");
  await page.keyboard.press("ArrowRight");
  await check("connection");
  await page.keyboard.press("ArrowLeft");
  await check("about");
  await page.keyboard.press("Home");
  await check("connection");
});

for (const width of [320, 338, 390]) {
  test(`terminal toolbar at ${width}px keeps 44px targets inside the header`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/");
    await page.waitForSelector(".xterm");
    const buttons = await page.locator(".terminal-head").evaluate(header => {
      const rect = header.getBoundingClientRect();
      return [...header.querySelectorAll(".term-tool")].filter(b => b.offsetWidth).map(b => {
        const box = b.getBoundingClientRect();
        return { id: b.id, width: box.width, height: box.height,
          inside: box.left >= rect.left - 1 && box.right <= rect.right + 1 };
      });
    });
    expect(buttons.map(b => b.id)).toContain("copyBtn");
    for (const button of buttons) {
      expect(button.width, button.id).toBeGreaterThanOrEqual(44);
      expect(button.height, button.id).toBeGreaterThanOrEqual(44);
      expect(button.inside, button.id).toBe(true);
    }
  });
}
