import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test("research navigation, search, filters, charts, units, and CSV export", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Market overview" })).toBeVisible();

  const nav = page.getByRole("navigation");
  await nav.getByRole("button", { name: "Market Explorer" }).click();
  await page.getByLabel("Search markets").fill("PURR");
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

test("explores market controls, volume distributions, and statistical diagnostics", async ({ page }) => {
  const explorerPairs = [
    { id: "purr-purr/usdc-hyperliquid", asset: "PURR", spot: "PURR/USDC", perp: "PURR", venue: "hyperliquid", quote: "USDC", status: "accepted", observations: 94 },
    ...Array.from({ length: 30 }, (_, index) => ({ id: `fixture-${String(index + 1).padStart(2, "0")}`, asset: `FIX${String(index + 1).padStart(2, "0")}`, spot: `FIX${index + 1}/USDC`, perp: `FIX${index + 1}`, venue: "hyperliquid", quote: "USDC", status: "unresolved", observations: 0 })),
  ];
  await page.route("**/api/v1/markets", (route) => route.fulfill({ json: { items: explorerPairs, total: explorerPairs.length } }));
  await page.goto("/");
  const nav = page.getByRole("navigation");
  await nav.getByRole("button", { name: "Market Explorer" }).click();
  await expect(page.getByRole("heading", { name: "Market matrix" })).toBeVisible();
  await page.getByLabel("Search markets").fill("PURR");
  await expect(page.getByRole("row", { name: /PURR/ })).toBeVisible();
  await page.getByRole("button", { name: "Basis bps" }).click();
  await page.getByRole("button", { name: "Add to watchlist PURR" }).click();
  await expect(page.getByRole("button", { name: "Remove from watchlist PURR" })).toBeVisible();
  await page.getByRole("button", { name: /Watchlist \(1\)/ }).click();
  await expect(page.getByRole("row", { name: /PURR/ })).toBeVisible();
  await page.getByText(/Columns \(18\)/).click();
  await page.getByRole("checkbox", { name: "Quote" }).uncheck();
  await expect(page.getByRole("columnheader", { name: "Quote" })).toHaveCount(0);
  await page.getByLabel("Search markets").fill("");
  await page.getByRole("button", { name: /Watchlist \(1\)/ }).click();
  await page.getByLabel("Rows per page").selectOption("10");
  await expect(page.getByText("Page 1 of 4")).toBeVisible();
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByText("Page 2 of 4")).toBeVisible();
  await page.getByRole("button", { name: "Previous" }).click();
  await nav.getByRole("button", { name: "Basis Terminal" }).click();
  await nav.getByRole("button", { name: "Market Explorer" }).click();
  await page.getByLabel("Search markets").fill("PURR");
  await expect(page.getByRole("button", { name: "Remove from watchlist PURR" })).toBeVisible();

  await nav.getByRole("button", { name: "Volume Intelligence" }).click();
  await expect(page.getByRole("heading", { name: "Relative activity share" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Perpetual to spot volume ratio" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Basis versus relative volume" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "UTC hour activity" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Execution-size quantiles" })).toBeVisible();
  await page.getByLabel("Aggregate volume units").selectOption("quote");

  await nav.getByRole("button", { name: "Statistical Lab" }).click();
  await expect(page.getByRole("heading", { name: "Empirical cumulative distribution" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Observed basis histogram" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Quantile analysis" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Observed basis boxplots" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Basis autocorrelation" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Basis regime transitions" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Mean-reversion diagnostics" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Divergence duration survival" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "UTC weekday seasonality" })).toBeVisible();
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

  const checkAccessibility = async (name: string) => {
    const accessibility = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    if (accessibility.violations.length) {
      console.error(`${name}: ${JSON.stringify(accessibility.violations.map(({ id, nodes }) => ({ id, targets: nodes.map((node) => ({ target: node.target, summary: node.failureSummary })) })))}`);
    }
    expect(accessibility.violations, `${name} accessibility violations`).toEqual([]);
  };
  await checkAccessibility("Overview");
  for (const [section, heading] of [["Market Explorer", "Market matrix"], ["Volume Intelligence", "Relative activity share"], ["Statistical Lab", "Observed basis histogram"]]) {
    await page.getByRole("navigation").getByRole("button", { name: section }).click();
    await expect(page.getByRole("heading", { name: heading })).toBeVisible();
    await checkAccessibility(section);
  }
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
    const nav = page.getByRole("navigation");
    for (const [section, heading] of [
      ["Market Explorer", "Market matrix"],
      ["Volume Intelligence", "Relative activity share"],
      ["Statistical Lab", "Observed basis histogram"],
    ]) {
      if (width <= 768 && section !== "Market Explorer") await page.getByRole("button", { name: "Open navigation" }).click();
      await nav.getByRole("button", { name: section }).click();
      await expect(page.getByRole("heading", { name: heading })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
  });
}
