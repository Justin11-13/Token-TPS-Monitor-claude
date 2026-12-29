import { expect, test } from "@playwright/test";
import { mockApi } from "./fixtures";

for (const view of ["speedtest", "intelligence"]) {
  test(view + " submits a visible Codex model without prior usage", async ({ page }) => {
    await mockApi(page);
    await page.route("**/codex/models", route => route.fulfill({ json: { items: [
      { model: "qa-new-model", efforts: ["low", "ultra", "persistent"] },
      { model: "qa-other", efforts: ["low", "high"] },
    ] } }));
    await page.goto("/" + view + "?provider=codex");
    const model = page.getByRole("button", { name: /^Codex model/ });
    const effort = page.getByRole("button", { name: /^Codex effort/ });
    const option = (name: string) => page.getByRole("menuitemradio", { name, exact: true });
    await model.click();
    await option("qa-new-model").click();
    await effort.click();
    await option("persistent").click();
    await model.click();
    await option("qa-other").click();
    await expect(effort).toContainText("Default effort");
    await effort.click();
    await expect(option("persistent")).toHaveCount(0);
    await option("high").click();
    const sent = page.waitForRequest(r => r.method() === "POST" && r.url().includes("/" + view + "/runs"));
    await page.getByRole("button", { name: view === "speedtest" ? "Run Codex test" : "Test Codex", exact: true }).click();
    expect((await sent).postDataJSON()).toMatchObject({ provider: "codex", model: "qa-other", effort: "high" });
  });
}

test("Codex model list falls back to usage when the cache is unavailable", async ({ page }) => {
  await mockApi(page);
  await page.goto("/speedtest?provider=codex");
  await page.getByRole("button", { name: /^Codex model/ }).click();
  await expect(page.getByRole("menuitemradio", { name: "qa-codex-large" })).toBeVisible();
});
