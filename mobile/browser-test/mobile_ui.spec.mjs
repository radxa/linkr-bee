import { test, expect } from "@playwright/test";

async function openTerminal(page) {
  await page.route("**/app.js?*", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, body: await response.text() + "\nwindow.__mobileUi = { state, setConnected };" });
  });
  await page.goto("/");
  await page.waitForFunction(() => window.__mobileUi?.state.term);
  await page.evaluate(() => {
    const { state, setConnected } = window.__mobileUi;
    window.sent = [];
    state.mode = "ws";
    state.ws = { readyState: 1, send: bytes => window.sent.push([...bytes]) };
    setConnected(true);
  });
}

test("favorite keys expand without writing UART or closing the keyboard", async ({ page }) => {
  await openTerminal(page);
  await expect(page.locator('[data-terminal-key="Tab"]')).toBeVisible();
  await expect(page.locator('[data-modifier="alt"]')).toBeHidden();
  await page.locator("#terminalKeysToggle").tap();
  await expect(page.locator('[data-modifier="alt"]')).toBeVisible();
  expect(await page.evaluate(() => window.sent)).toEqual([]);
  await expect(page.locator(".xterm-helper-textarea")).toBeFocused();
  await page.locator('[data-modifier="alt"]').tap();
  await page.keyboard.type("c");
  await expect.poll(() => page.evaluate(() => window.sent.at(-1))).toEqual([27, 99]);
});

test("favorite choices survive reload and never send a command", async ({ page }) => {
  await openTerminal(page);
  await page.locator("#terminalKeysToggle").tap();
  await page.locator("#terminalKeysCustomize").tap();
  const dialog = page.locator("#terminalKeyPreferences");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Control+Shift+K");
  await expect(page.locator("#agentPanel")).toBeHidden();
  expect(await page.evaluate(() => window.sent)).toEqual([]);
  await dialog.locator('input[value="Tab"]').uncheck();
  await dialog.locator('input[value="modifier:alt"]').check();
  await dialog.locator("[data-done]").click();
  await page.locator("#terminalKeysToggle").tap();
  await expect(page.locator('[data-terminal-key="Tab"]')).toBeHidden();
  await expect(page.locator('[data-modifier="alt"]')).toBeVisible();
  expect(await page.evaluate(() => window.sent)).toEqual([]);
  await page.reload();
  await expect(page.locator('[data-terminal-key="Tab"]')).toBeHidden();
  await expect(page.locator('[data-modifier="alt"]')).toBeVisible();
  await page.locator("#terminalKeysToggle").tap();
  await page.locator("#terminalKeysCustomize").tap();
  await dialog.locator("[data-reset]").click();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.locator("#terminalKeysToggle").tap();
  await expect(page.locator('[data-terminal-key="Tab"]')).toBeVisible();
  await expect(page.locator('[data-modifier="alt"]')).toBeHidden();
});

test("denied preference storage keeps this session usable", async ({ page }) => {
  await openTerminal(page);
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key === "linkr-terminal-favorite-keys") throw new Error("blocked");
      return original.call(this, key, value);
    };
  });
  await page.locator("#terminalKeysToggle").tap();
  await page.locator("#terminalKeysCustomize").tap();
  const dialog = page.locator("#terminalKeyPreferences");
  await dialog.locator('input[value="modifier:alt"]').check();
  await expect(dialog.locator('[role="status"]')).toContainText(/this session|本次会话/);
  await dialog.locator("[data-done]").click();
  await page.locator("#terminalKeysToggle").tap();
  await expect(page.locator('[data-modifier="alt"]')).toBeVisible();
});

test("narrow key chooser scrolls every label clear of its heading and actions", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await page.addInitScript(() => localStorage.setItem("linkr-lang", "en"));
  await openTerminal(page);
  const toggle = page.locator("#terminalKeysToggle");
  const interrupt = await page.locator("#breakButton").boundingBox();
  const more = await toggle.boundingBox();
  expect(interrupt.x).toBeCloseTo(more.x, 0);
  expect(interrupt.y).toBeCloseTo((await page.locator("#focusTerminalButton").boundingBox()).y, 0);
  expect(more.y).toBeCloseTo((await page.locator("#pasteTerminalButton").boundingBox()).y, 0);
  await toggle.tap();
  await page.locator("#terminalKeysCustomize").tap();
  const dialog = page.locator("#terminalKeyPreferences");
  const keyboard = dialog.getByText("Keyboard", { exact: true });
  await expect(keyboard).toBeVisible();
  expect((await keyboard.boundingBox()).height).toBeCloseTo((await dialog.getByText("Esc", { exact: true }).boundingBox()).height, 0);
  const checkbox = await dialog.locator('input[value="keyboard"]').boundingBox();
  expect(checkbox.width).toBeCloseTo(checkbox.height, 0);
  const last = dialog.locator(".check").last();
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport({ ratio: 1 });
  await expect(dialog.locator("h2")).toBeInViewport({ ratio: 1 });
  const done = dialog.locator("[data-done]");
  await expect(done).toBeInViewport({ ratio: 1 });
  const label = await last.boundingBox();
  expect(label.y + label.height).toBeLessThanOrEqual((await done.boundingBox()).y);
});

test("many favorite keys scroll without pushing the terminal off the screen", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.addInitScript(() => localStorage.setItem("linkr-terminal-favorite-keys",
    JSON.stringify(["keyboard", "Escape", "Tab", "modifier:ctrl", "paste", "Enter",
      "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"])));
  await openTerminal(page);
  const keys = page.locator(".terminal-key-scroll");
  await expect(keys).toHaveCSS("touch-action", "pan-y");
  expect(await keys.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  const end = keys.locator('[data-terminal-key="End"]');
  await end.scrollIntoViewIfNeeded();
  await expect(end).toBeInViewport({ ratio: 1 });
  await expect(page.locator("#terminalOutput")).toBeInViewport({ ratio: 1 });
  await expect(page.locator("#breakButton")).toBeInViewport({ ratio: 1 });
  await expect(page.locator("#terminalKeysToggle")).toBeInViewport({ ratio: 1 });
});

for (const [width, height, visibleHeight] of [[320, 568, 280], [568, 320, 192], [844, 390, 230]]) {
  test(`compact ${width}x${height} keeps output and keys usable above the IME`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await openTerminal(page);
    await expect(page.locator("#presetChips")).toBeHidden();
    const outputHeight = () => page.locator("#terminalOutput").evaluate(el => el.clientHeight);
    await expect.poll(outputHeight).toBeGreaterThan(width === 568 ? 75 : 150);
    await page.locator("#terminalKeysToggle").tap();
    await page.evaluate(height => {
      Object.defineProperty(visualViewport, "height", { configurable: true, get: () => height });
      visualViewport.dispatchEvent(new Event("resize"));
    }, visibleHeight);
    await expect(page.locator("html")).toHaveClass(/soft-keyboard-open/);
    await expect(page.locator("#terminalKeysToggle")).toHaveAttribute("aria-expanded", "false");
    await expect.poll(outputHeight).toBeGreaterThan(64);
    await expect.poll(() => page.locator("#terminalKeyBar").evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(visibleHeight);
    expect(await visibleFavorites(page)).toHaveLength(8);
    for (const tool of await page.locator(".terminal-head .term-tool:visible").all()) {
      const box = await tool.boundingBox();
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    }
  });
}

test("advanced settings reveal validation errors and preserve hidden configuration", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#agentButton")).toBeVisible();
  await page.locator("#panelToggle").tap();
  await page.locator('[data-settings-target="ai"]').tap();
  const advanced = page.locator("#agentAdvancedSettings");
  await expect(advanced).not.toHaveAttribute("open");
  await expect.poll(() => page.locator("#agentSettingsSave").evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(844);
  await page.locator("#agentEndpoint").fill("https://agent.test/v1");
  await page.locator("#agentModel").fill("test-model");
  await advanced.locator("summary").tap();
  await expect.poll(() => page.locator("#agentSettingsSave").evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(844);
  await page.locator("#agentHeaders").fill("Bad Name: value");
  await advanced.locator("summary").tap();
  await page.locator("#agentSettingsSave").tap();
  await expect(advanced).toHaveAttribute("open", "");
  await expect(page.locator("#agentHeaders")).toBeFocused();
  await page.locator("#agentHeaders").fill("x-test: preserved");
  await advanced.locator("summary").tap();
  await page.locator("#agentSettingsSave").tap();
  await expect(page.locator("#agentSettingsStatus")).toContainText(/saved|已保存/);
  await page.reload();
  await page.locator("#panelToggle").tap();
  await expect(page.locator("#agentHeaders")).toHaveValue("x-test: preserved");
  await expect(page.locator("#agentAdvancedSettings")).not.toHaveAttribute("open");
});

test("landscape settings keep an editable field and save controls above the IME", async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await page.goto("/");
  await expect(page.locator("#agentButton")).toBeVisible();
  await page.locator("#panelToggle").tap();
  await page.locator('[data-settings-target="ai"]').tap();
  await page.locator("#agentModel").fill("keyboard-model");
  await page.evaluate(() => {
    Object.defineProperty(visualViewport, "height", { configurable: true, get: () => 230 });
    visualViewport.dispatchEvent(new Event("resize"));
  });
  await expect(page.locator("html")).toHaveClass(/soft-keyboard-open/);
  await expect.poll(() => page.locator(".agent-settings-scroll").evaluate(el => el.clientHeight)).toBeGreaterThanOrEqual(44);
  await expect.poll(() => page.locator("#agentSettingsSave").evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(230);
  await expect(page.locator("#drawerClose")).toBeVisible();
});

async function visibleFavorites(page) {
  return page.locator(".terminal-key-scroll").evaluate(strip => {
    const left = strip.getBoundingClientRect().left;
    const right = left + strip.clientWidth;
    return [...strip.querySelectorAll("[data-favorite-key]")].filter(button => {
      const box = button.getBoundingClientRect();
      return box.width >= 44 && box.height >= 44 && box.left >= left - 1 && box.right <= right + 1;
    }).map(button => button.textContent.trim() || button.id).sort();
  });
}

for (const width of [320, 338, 360, 390, 430]) {
  test(`phone ${width} opens More with the same eight favorites fully visible`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await openTerminal(page);
    const favorites = await visibleFavorites(page);
    expect(favorites).toHaveLength(8);
    const toggle = page.locator("#terminalKeysToggle");
    await toggle.tap();
    expect(await visibleFavorites(page)).toEqual(favorites);
    await page.locator(".terminal-navigation").scrollIntoViewIfNeeded();
    await toggle.tap();
    await toggle.tap();
    expect(await visibleFavorites(page)).toEqual(favorites);
    expect(await page.evaluate(() => window.sent)).toEqual([]);
  });
}

test("custom navigation favorites keep one choice and send one sequence per tap", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("linkr-terminal-favorite-keys",
    JSON.stringify(["keyboard", "Escape", "Tab", "modifier:ctrl", "paste", "Enter", "ArrowRight", "modifier:alt"])));
  await openTerminal(page);
  const favorites = await visibleFavorites(page);
  expect(favorites).toContain("→");
  await page.locator("#terminalKeysToggle").tap();
  expect(await visibleFavorites(page)).toEqual(favorites);
  await expect(page.locator('#terminalKeyPreferences input[value="ArrowRight"]')).toHaveCount(1);
  await page.locator('[data-navigation-shortcut="ArrowRight"]').tap();
  await page.locator('.terminal-navigation [data-terminal-key="ArrowRight"]').tap();
  await expect.poll(() => page.evaluate(() => window.sent)).toEqual([[27, 91, 67], [27, 91, 67]]);
});

async function keyRects(page) {
  return page.evaluate(() => {
    const keys = ["Home", "End", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"];
    const result = {};
    for (const key of keys) {
      const el = document.querySelector(`[data-terminal-key="${key}"]`);
      const box = el.getBoundingClientRect();
      result[key] = { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height };
    }
    return result;
  });
}

for (const viewport of [{ width: 1024, height: 640 }, { width: 1440, height: 900 }]) {
  test(`wide ${viewport.width}x${viewport.height} shows arrow keys in up-down-left-right order on one row`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await openTerminal(page);
    const rects = await keyRects(page);
    expect(Math.abs(rects.ArrowDown.top - rects.ArrowUp.top)).toBeLessThanOrEqual(1);
    expect(Math.abs(rects.ArrowLeft.top - rects.ArrowUp.top)).toBeLessThanOrEqual(1);
    expect(Math.abs(rects.ArrowRight.top - rects.ArrowUp.top)).toBeLessThanOrEqual(1);
    expect(rects.ArrowUp.left).toBeLessThan(rects.ArrowDown.left);
    expect(rects.ArrowDown.left).toBeLessThan(rects.ArrowLeft.left);
    expect(rects.ArrowLeft.left).toBeLessThan(rects.ArrowRight.left);
  });
}

for (const viewport of [{ width: 640, height: 1024 }, { width: 390, height: 844 }]) {
  test(`portrait ${viewport.width}x${viewport.height} expanded keys form an inverted-T arrow cluster`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await openTerminal(page);
    await page.locator("#terminalKeysToggle").tap();
    await page.locator(".terminal-navigation").scrollIntoViewIfNeeded();
    const rects = await keyRects(page);
    // Row 2: left, down, right
    expect(Math.abs(rects.ArrowLeft.top - rects.ArrowDown.top)).toBeLessThanOrEqual(1);
    expect(Math.abs(rects.ArrowRight.top - rects.ArrowDown.top)).toBeLessThanOrEqual(1);
    expect(rects.ArrowLeft.left).toBeLessThan(rects.ArrowDown.left);
    expect(rects.ArrowDown.left).toBeLessThan(rects.ArrowRight.left);
    // Row 1: home, up, end; up directly above down in the same column
    expect(Math.abs(rects.Home.top - rects.ArrowUp.top)).toBeLessThanOrEqual(1);
    expect(Math.abs(rects.End.top - rects.ArrowUp.top)).toBeLessThanOrEqual(1);
    expect(rects.Home.left).toBeLessThan(rects.ArrowUp.left);
    expect(rects.ArrowUp.left).toBeLessThan(rects.End.left);
    expect(rects.ArrowUp.bottom).toBeLessThanOrEqual(rects.ArrowDown.top + 1);
    expect(Math.abs(rects.ArrowUp.left - rects.ArrowDown.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(rects.ArrowUp.right - rects.ArrowDown.right)).toBeLessThanOrEqual(1);
    // Touch target size >= 44px
    for (const [name, box] of Object.entries(rects)) {
      expect(box.width, `${name} width`).toBeGreaterThanOrEqual(44);
      expect(box.height, `${name} height`).toBeGreaterThanOrEqual(44);
    }
  });
}
