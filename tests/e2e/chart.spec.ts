import { expect, test } from "@playwright/test";

const bars = (page: import("@playwright/test").Page) => page.getByTestId("chart").getAttribute("data-bars").then(Number);

test("renders candles for the default symbol", async ({ page }, testInfo) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: /ETHUSD/ })).toBeVisible();
  await expect(page.getByRole("radio", { name: "15m", exact: true })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("chart").locator("canvas").first()).toBeVisible();
  await expect.poll(() => bars(page)).toBeGreaterThan(100);
  await expect(page.getByTestId("last-price")).toBeVisible();
  // The badge shows only for the mock provider.
  await expect(page.getByText("MOCK DATA")).toHaveCount(testInfo.project.name === "mock" ? 1 : 0);
});

test("switches through all four timeframes and updates the URL", async ({ page }) => {
  await page.goto("/?symbol=BTCUSD&tf=5m");
  await expect.poll(() => bars(page)).toBeGreaterThan(100);
  const seen = new Map<string, number>();
  for (const [label, tf] of [["15m", "15m"], ["1H", "1h"], ["4H", "4h"], ["5m", "5m"]]) {
    await page.getByRole("radio", { name: label, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`tf=${tf}`));
    await expect(page.getByRole("radio", { name: label, exact: true })).toHaveAttribute("aria-checked", "true");
    await expect.poll(() => bars(page)).toBeGreaterThan(100);
    seen.set(tf, await bars(page));
  }
  // Initial loads differ per timeframe (PLAN.md §1): 5m≈576, 15m≈480, 1h≈720, 4h≈540.
  expect(new Set(seen.values()).size).toBeGreaterThan(1);
});

test("picks a symbol from the searchable list", async ({ page }) => {
  await page.goto("/?symbol=BTCUSD&tf=1h");
  await expect.poll(() => bars(page)).toBeGreaterThan(100);
  const before = await page.getByTestId("last-price").textContent();

  await page.getByRole("button", { name: /BTCUSD/ }).click();
  await page.getByRole("combobox").fill("eur");
  await expect(page.getByRole("option")).toHaveCount(1);
  await page.getByRole("combobox").press("Enter");

  await expect(page).toHaveURL(/symbol=EURUSD/);
  await expect(page.getByRole("button", { name: /EURUSD/ })).toBeVisible();
  await expect(page.getByTestId("last-price")).not.toHaveText(before ?? "");
  await expect(page.getByTestId("last-price")).toContainText(/^\d\.\d{4}/);
});

test("falls back to defaults for unknown URL params", async ({ page }) => {
  await page.goto("/?symbol=NOPE&tf=1d");
  await expect(page.getByRole("button", { name: /ETHUSD/ })).toBeVisible();
  await expect(page.getByRole("radio", { name: "15m", exact: true })).toHaveAttribute("aria-checked", "true");
});
