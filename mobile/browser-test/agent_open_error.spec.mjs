import { test, expect } from "@playwright/test";

test("a failure while opening the assistant is shown as a toast and leaves the panel closed", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#agentButton")).toBeVisible();
  await page.evaluate(() => {
    /* Opening the assistant reads fullscreenElement before anything else. A
     * failure there rejects the open path itself, which is what has to be
     * surfaced to the user instead of being appended to the hidden panel. */
    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      get: () => {
        throw new Error("simulated fullscreen read failure");
      },
    });
  });

  await page.locator("#agentButton").click();

  const toast = page.locator(".toast-error");
  await expect(toast).toBeVisible();
  await expect(toast).toContainText("simulated fullscreen read failure");
  await expect(page.locator("#agentPanel")).toBeHidden();
  /* The failure belongs in visible UI, not in the hidden transcript. */
  await expect(page.locator("#agentMessages")).not.toContainText("simulated fullscreen read failure");
});
