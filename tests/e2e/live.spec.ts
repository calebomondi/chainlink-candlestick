import { expect, test } from "@playwright/test";

test("goes live and the live bar's close moves", async ({ page }) => {
  await page.goto("/?symbol=BTCUSD&tf=5m");
  await expect(page.getByTestId("status")).toHaveAttribute("data-status", "live", { timeout: 10_000 });
  const price = page.getByTestId("last-price").locator(".price");
  const first = await price.textContent();
  await expect(price).not.toHaveText(first ?? "", { timeout: 5_000 });
});

test("switching timeframe keeps the stream connected", async ({ page }) => {
  let streams = 0;
  page.on("request", (r) => r.url().includes("/api/stream") && streams++);
  await page.goto("/?symbol=ETHUSD&tf=15m");
  await expect(page.getByTestId("status")).toHaveAttribute("data-status", "live", { timeout: 10_000 });
  await page.getByRole("radio", { name: "1H", exact: true }).click();
  await page.getByRole("radio", { name: "4H", exact: true }).click();
  await expect(page).toHaveURL(/tf=4h/);
  await expect(page.getByTestId("status")).toHaveAttribute("data-status", "live");
  expect(streams).toBe(1);
});

test("switching symbol reconnects for the new symbol", async ({ page }) => {
  const streamUrls: string[] = [];
  page.on("request", (r) => r.url().includes("/api/stream") && streamUrls.push(r.url()));
  await page.goto("/?symbol=ETHUSD&tf=15m");
  await expect(page.getByTestId("status")).toHaveAttribute("data-status", "live", { timeout: 10_000 });
  await page.getByRole("button", { name: /ETHUSD/ }).click();
  await page.getByRole("combobox").fill("sol");
  await page.getByRole("combobox").press("Enter");
  await expect(page.getByTestId("status")).toHaveAttribute("data-status", "live", { timeout: 10_000 });
  expect(streamUrls.at(-1)).toContain("symbols=SOLUSD");
});
