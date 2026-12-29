import { expect, test } from "@playwright/test";

for (const missing of ["localStorage getter", "storage methods", "randomUUID", "Web Crypto"]) {
  test(`terminal and demo start without ${missing}`, async ({ page }) => {
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(mode => {
      const denied = () => { throw new DOMException("Storage blocked", "SecurityError"); };
      if (mode === "localStorage getter") Object.defineProperty(window, "localStorage", { get: denied });
      if (mode === "storage methods") {
        for (const method of ["getItem", "setItem", "removeItem"]) Storage.prototype[method] = denied;
      }
      if (mode === "randomUUID") Object.defineProperty(crypto, "randomUUID", { value: undefined });
      if (mode === "Web Crypto") Object.defineProperty(window, "crypto", { value: undefined });
    }, missing);
    await page.goto("/?demo=board");
    await expect(page.locator("#boardLedStatus")).toContainText("001830");
    await expect(page.locator(".xterm")).toHaveCount(1);
    await expect(page.locator("#agentPanel")).toHaveCount(1);
    expect(errors).toEqual([]);
  });
}

test("assistant leaves the draft intact when secure IDs are unavailable", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("linkr-lang", "en");
    localStorage.setItem("linkr-agent-model", JSON.stringify({
      endpoint: "https://model.test/v1", model: "mock", apiKey: "test",
    }));
    Object.defineProperty(window, "crypto", { value: undefined });
  });
  await page.route("https://model.test/**", route => route.abort());
  await page.goto("/");
  await page.locator("#agentButton").click();
  await page.locator("#agentQuestion").fill("Check the board");
  await page.locator("#agentAsk").click();
  await expect(page.locator("#agentStatus")).toContainText("secure ID");
  await expect(page.locator("#agentQuestion")).toHaveValue("Check the board");
});
