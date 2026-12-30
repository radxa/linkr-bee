import { expect, test } from "@playwright/test";

async function openFlasher(page, serialAvailable = true) {
  await page.addInitScript(available => {
    const serial = new EventTarget();
    serial.getPorts = async () => [{ getInfo: () => ({ usbVendorId: 0x303a, usbProductId: 0x1001 }) }];
    Object.defineProperty(navigator, "serial", { value: available ? serial : undefined });
  }, serialAvailable);
  await page.route("**/firmware/manifest.json?*", route => route.fulfill({ json: {
    version: "test",
    boards: [
      { slug: "linkr-bee-x1-0", chip: "ESP32-C3", flash_address: "0x00000000", size: 1403333, sha256: "ad25".repeat(16) },
      { slug: "esp32-cam", chip: "ESP32", name: "ESP32-CAM" },
    ],
  } }));
  await page.goto("/flash.html");
  await expect(page.locator("#downloadButton")).toBeEnabled();
}

for (const [width, touch] of [[320, true], [834, true], [1024, true], [1440, false]]) {
  test.describe(`flasher at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 }, hasTouch: touch, isMobile: touch });

    test("controls stay aligned and board-specific help follows the picker", async ({ page }) => {
      await openFlasher(page);
      await expect(page.locator("#watchdogButton")).toBeEnabled();
      const board = page.getByRole("combobox", { name: /Board/ });
      const port = page.getByRole("combobox", { name: /COM Port/ });
      await expect(port).toHaveAttribute("aria-describedby", "portHint");
      await expect(port).toContainText("303A:1001");
      await expect(page.getByRole("combobox")).toHaveCount(3);

      const issues = await page.evaluate(minimum => {
        const issues = [];
        for (const el of document.querySelectorAll("h1, button, a, .select-value, .board-facts dd")) {
          if (!el.getClientRects().length) continue;
          const { width, height } = el.getBoundingClientRect();
          if (el.matches("button, a") && Math.min(width, height) < minimum) issues.push(el.id || el.textContent);
          if (el.scrollWidth > el.clientWidth + 1) issues.push(el.textContent);
        }
        if (document.querySelector("#factHash").offsetHeight > document.querySelector("#factSize").offsetHeight) {
          issues.push("wrapped checksum");
        }
        return issues;
      }, touch ? 44 : 36);
      expect(issues).toEqual([]);
      if (width >= 960) {
        const setup = await page.locator(".flash-setup").boundingBox();
        const release = await page.locator(".release-card").boundingBox();
        expect(release.y).toBeCloseTo(setup.y);
        await expect(page.getByRole("log")).toBeInViewport({ ratio: 1 });
      }

      await board.click();
      await expect(page.getByRole("option", { name: "ESP32-CAM" })).toBeInViewport();
      await board.press("End");
      await board.press("Enter");
      await expect(page.locator("#boardSelect")).toHaveValue("esp32-cam");
      await expect(page.locator("#camPrep")).toBeVisible();
      await expect(page.locator("#watchdogButton")).toBeHidden();
      await expect(page.locator("#watchdogHint")).toBeHidden();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      if (width >= 960) await expect(page.getByRole("log")).toBeInViewport();
    });
  });
}

test("browsers without Web Serial still offer firmware downloads", async ({ page }) => {
  await openFlasher(page, false);
  await expect(page.locator("#unsupported")).toBeVisible();
  await expect(page.getByRole("combobox")).toHaveCount(1);
  await expect(page.locator("#connectButton")).toBeHidden();
  await expect(page.locator("#resetButton")).toBeHidden();
  await expect(page.locator("#downloadButton")).toBeInViewport();
  await expect(page.locator("#status")).toContainText("下载固件 ZIP");
});

for (const empty of [true, false]) {
  test(`${empty ? "empty" : "unavailable"} firmware list clears the loading state`, async ({ page }) => {
    await page.addInitScript(() => Object.defineProperty(navigator, "serial", { value: undefined }));
    await page.route("**/firmware/manifest.json?*", route => route.fulfill(
      empty ? { json: { version: "test", boards: [] } } : { status: 404 },
    ));
    await page.route("**/releases/latest", route => route.fulfill({ status: 503 }));
    await page.goto("/flash.html");
    const board = page.getByRole("combobox", { name: /Board/ });
    await expect(board).toHaveText(empty ? "暂无可用固件" : "无法读取固件清单");
    await expect(board).toBeDisabled();
    await expect(page.locator("#downloadButton")).toBeDisabled();
    await expect(page.locator("#status")).toContainText("GitHub Releases");
    await expect(page.locator("#releaseLink")).toBeVisible();
  });
}
