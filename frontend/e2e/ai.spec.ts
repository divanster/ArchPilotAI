import { expect, test } from "@playwright/test";

// The AI Playground is an advanced tool: it is only rendered with "Show advanced" on.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() =>
    window.localStorage.setItem("archpilot.showAdvanced", "1"),
  );
});

test("generates an answer with the fake provider", async ({ page }) => {
  await page.goto("/#/playground");
  await expect(page.getByText("Backend: ok")).toBeVisible();

  const prompt = "Explain the benefits of a modular monolith.";
  await page.getByLabel("Prompt").fill(prompt);
  await page.getByRole("button", { name: "Generate", exact: true }).click();

  const result = page.getByLabel("AI result");
  await expect(result).toContainText(`Fake answer to: ${prompt}`);
  await expect(result.getByText("fake", { exact: true }).first()).toBeVisible();
});
