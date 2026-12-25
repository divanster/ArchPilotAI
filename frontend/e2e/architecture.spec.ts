import { expect, test, type Page } from "@playwright/test";

const unique = (label: string) =>
  `${label} ${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

// Pages are scoped to the open project (route and breadcrumb), not a per-page select.
const expectScopedTo = (page: Page, name: string) =>
  expect(
    page.getByRole("button", { name: `Switch project, current: ${name}` }),
  ).toBeVisible();

test("generates architecture from confirmed requirements and persists review", async ({
  page,
}) => {
  await page.goto("/#/projects");
  await expect(page.getByText("Backend: ok")).toBeVisible();

  const name = unique("Arch");
  await page.getByRole("button", { name: "New project" }).click();
  const dialog = page.getByRole("dialog", { name: "New project" });
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByRole("button", { name: "Create project" }).click();
  await page.getByRole("button", { name, exact: true }).click();
  await page.getByRole("button", { name: "Open documents" }).click();
  await page.getByLabel("Document file").setInputFiles({
    name: "arch-spec.md",
    mimeType: "text/markdown",
    buffer: Buffer.from(
      "# Synthetic spec\n\nThe system shall export reports as PDF.\nUsers must authenticate before accessing data.\n",
    ),
  });
  await page.getByRole("button", { name: "Upload document" }).click();
  await expect(
    page.getByRole("button", { name: "arch-spec.md", exact: true }),
  ).toBeVisible();

  await page.getByRole("link", { name: /Requirements/ }).click();
  await expectScopedTo(page, name);
  const requirements = page.getByRole("region", { name: "Requirements" });
  await requirements
    .getByLabel("Document to extract from")
    .selectOption({ label: "arch-spec.md" });
  await requirements
    .getByRole("button", { name: "Extract requirements" })
    .click();
  const items = requirements.getByRole("listitem");
  await expect(items).toHaveCount(2);
  await items.nth(0).getByRole("button", { name: "Confirm" }).click();
  await expect(items.nth(0).getByTestId("requirement-status")).toHaveText(
    "confirmed",
  );

  await page.getByRole("link", { name: /Architecture/ }).click();
  await expectScopedTo(page, name);
  const arch = page.getByRole("region", { name: "Architecture" });
  await expect(arch.getByText("No architecture proposals yet.")).toBeVisible();
  await arch.getByRole("button", { name: "Generate architecture" }).click();

  await expect(arch.getByTestId("proposal-status")).toHaveText("draft");
  await expect(
    arch.getByRole("img", { name: "Component diagram" }),
  ).toBeVisible();
  await expect(arch.getByTestId("diagram-node").first()).toBeVisible();
  // Without "Show advanced" the coverage matrix is a summary with a "details" link.
  const coverage = arch
    .locator(".card")
    .filter({
      has: page.getByRole("heading", { name: "Requirement coverage" }),
    });
  await expect(coverage).toContainText("requirements addressed");
  await coverage.getByRole("button", { name: "details" }).click();
  await expect(arch.getByTestId("coverage-row")).toHaveCount(1);
  await expect(arch.getByTestId("coverage-summary")).toContainText(
    "a person must review",
  );
  await expect(arch.getByText("Coverage not recorded")).toHaveCount(0);

  await arch.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(arch.getByTestId("proposal-status")).toHaveText("approved");

  await page.reload();
  await expect(page.getByText("Backend: ok")).toBeVisible();
  const after = page.getByRole("region", { name: "Architecture" });
  await expect(after.getByTestId("proposal-status")).toHaveText("approved");
  await expect(
    after.getByRole("button", { name: "Approve", exact: true }),
  ).toBeDisabled();
});

test("index -> generate -> cited passage -> open the source document", async ({
  page,
}) => {
  await page.goto("/#/projects");
  await expect(page.getByText("Backend: ok")).toBeVisible();

  const name = unique("Cite");
  await page.getByRole("button", { name: "New project" }).click();
  const dialog = page.getByRole("dialog", { name: "New project" });
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByRole("button", { name: "Create project" }).click();
  await page.getByRole("button", { name, exact: true }).click();
  await page.getByRole("button", { name: "Open documents" }).click();
  await page.getByLabel("Document file").setInputFiles({
    name: "cite-spec.md",
    mimeType: "text/markdown",
    buffer: Buffer.from(
      "# Synthetic spec\n\nThe system shall export reports as PDF.\nUsers must authenticate before accessing data.\n",
    ),
  });
  await page.getByRole("button", { name: "Upload document" }).click();
  await expect(
    page.getByRole("button", { name: "cite-spec.md", exact: true }),
  ).toBeVisible();

  await page.getByRole("link", { name: /Requirements/ }).click();
  await expectScopedTo(page, name);
  const requirements = page.getByRole("region", { name: "Requirements" });
  await requirements
    .getByLabel("Document to extract from")
    .selectOption({ label: "cite-spec.md" });
  await requirements
    .getByRole("button", { name: "Extract requirements" })
    .click();
  const items = requirements.getByRole("listitem");
  await expect(items).toHaveCount(2);
  await items.nth(0).getByRole("button", { name: "Confirm" }).click();
  await expect(items.nth(0).getByTestId("requirement-status")).toHaveText(
    "confirmed",
  );

  await page.getByRole("link", { name: /Documents/ }).click();
  await expectScopedTo(page, name);
  const search = page.getByRole("region", { name: "Document search" });
  await search.getByRole("button", { name: "Index cite-spec.md" }).click();
  await expect(
    search.getByRole("button", { name: "Reindex cite-spec.md" }),
  ).toBeVisible();

  await page.getByRole("link", { name: /Architecture/ }).click();
  await expectScopedTo(page, name);
  const arch = page.getByRole("region", { name: "Architecture" });
  await arch.getByRole("button", { name: "Generate architecture" }).click();
  await expect(arch.getByTestId("proposal-status")).toHaveText("draft");
  await expect(arch.getByTestId("retrieval-note")).toContainText(
    "unconfirmed document passages",
  );

  const link = arch.getByTestId("cited-passage").first().getByRole("link");
  await expect(link).toContainText("cite-spec.md");
  await link.click();

  const preview = page.getByRole("group", { name: "Document preview" });
  await expect(preview.getByRole("heading", { name: "cite-spec.md" })).toBeVisible();
  await expect(preview).toContainText("export reports as PDF");
});