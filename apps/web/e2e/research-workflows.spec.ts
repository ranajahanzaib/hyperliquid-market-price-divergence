import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test("research navigation, search, filters, charts, units, and CSV export", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Market overview" })).toBeVisible();

  const nav = page.getByRole("navigation");
  await nav.getByRole("button", { name: "Market Explorer" }).click();
  await page.getByPlaceholder("Search asset or market").fill("PURR");
  await expect(page.getByRole("row", { name: /PURR/ })).toBeVisible();
  await page.getByLabel("Start date in UTC").fill("2025-11-18");
  await page.getByLabel("End date in UTC").fill("2025-11-18");

  await nav.getByRole("button", { name: "Basis Terminal" }).click();
  await page.getByLabel("Select matched instrument pair").selectOption("purr-purr/usdc-hyperliquid");
  await expect(page.locator(".basisPanel canvas").first()).toBeVisible();
  await page.getByRole("button", { name: "%", exact: true }).click();
  await expect(page.getByRole("button", { name: "%", exact: true })).toHaveClass(/active/);
  await page.getByRole("button", { name: "Abs", exact: true }).click();

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export CSV" }).click();
  expect((await download).suggestedFilename()).toMatch(/basis-observations-.*\.csv/);
});

test("investigates a historical event and manages alerts and watchlists", async ({ page }) => {
  await page.goto("/");
  const nav = page.getByRole("navigation");
  await nav.getByRole("button", { name: "Divergence Events" }).click();
  await page.getByRole("button", { name: /Inspect PURR divergence event/ }).first().click();
  await expect(page.getByRole("heading", { name: /PURR event investigation/ })).toBeVisible();

  await nav.getByRole("button", { name: "Alert Rules" }).click();
  await page.getByLabel("Rule name").fill("Starter replay check");
  await page.getByLabel("Pair").selectOption("purr-purr/usdc-hyperliquid");
  await page.getByRole("button", { name: "Create rule" }).click();
  const rule = page.locator(".opsRule").filter({ hasText: "Starter replay check" });
  await expect(rule).toBeVisible();
  await rule.getByRole("button", { name: "Replay" }).click();
  await expect(page.getByRole("status")).toContainText("Replay complete");

  await nav.getByRole("button", { name: "Watchlist" }).click();
  await page.getByLabel("New watchlist name").fill("Browser research list");
  await page.getByRole("button", { name: "Create watchlist" }).click();
  await page.getByLabel("Add pair").selectOption("purr-purr/usdc-hyperliquid");
  await page.getByRole("button", { name: "Add pair" }).click();
  await expect(page.locator(".opsWatchItem")).toContainText("PURR");
});

test("exports chart images, changes theme, and passes WCAG 2.2 AA checks", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Market overview" })).toBeVisible();
  await page.waitForTimeout(500);
  await page.getByRole("button", { name: "Toggle theme" }).click();
  await expect(page.locator("main.shell")).toHaveClass(/light/);
  const chartDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "Chart PNG" }).click();
  expect((await chartDownload).suggestedFilename()).toMatch(/basis-.*\.png/);

  const accessibility = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  if (accessibility.violations.length) {
    console.error(JSON.stringify(accessibility.violations.map(({ id, nodes }) => ({
      id,
      targets: nodes.map((node) => ({ target: node.target, summary: node.failureSummary })),
    }))));
  }
  expect(accessibility.violations).toEqual([]);
});

test("API health endpoint is available to the application", async ({ request }) => {
  const response = await request.get("http://127.0.0.1:8080/healthz");
  expect(response.ok()).toBeTruthy();
  await expect(response.json()).resolves.toEqual({ status: "ok" });
});

for (const width of [375, 768, 1024, 1440, 1920]) {
  test(`keeps the overview usable at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Market overview" })).toBeVisible();
    const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(scrollWidth).toBeLessThanOrEqual(width);
    if (width <= 768) {
      await page.getByRole("button", { name: "Open navigation" }).click();
      await expect(page.getByRole("navigation").getByRole("button", { name: "Market Explorer" })).toBeVisible();
    }
  });
}
