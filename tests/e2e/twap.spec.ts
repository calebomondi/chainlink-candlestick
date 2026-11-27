import { expect, test, type Page } from "@playwright/test";

const attr = (page: Page, name: string) => page.getByTestId("chart").getAttribute(name).then(Number);
const bars = (page: Page) => attr(page, "data-bars");
const twapPoints = (page: Page) => attr(page, "data-twap-points");
const twapRadio = (page: Page, name: string) => page.getByRole("radiogroup", { name: "TWAP" }).getByRole("radio", { name, exact: true });

test("shows the session TWAP by default, in the line and the legend", async ({ page }) => {
  await page.goto("/?symbol=BTCUSD&tf=1h");
  await expect.poll(() => bars(page)).toBeGreaterThan(100);
  await expect(twapRadio(page, "Session")).toHaveAttribute("aria-checked", "true");
  await expect.poll(() => twapPoints(page)).toBeGreaterThan(0);
  // At most one point per bar. Fewer when the oldest loaded session is partial (TWAP_PLAN.md §1.2),
  // which depends on the time of day, so the exact count is covered by unit tests.
  expect(await twapPoints(page)).toBeLessThanOrEqual(await bars(page));
  await expect(page.getByTestId("ohlc-twap")).toContainText("TWAP");
});

test("turning TWAP off hides it and is remembered", async ({ page }) => {
  await page.goto("/?symbol=BTCUSD&tf=1h");
  await expect.poll(() => twapPoints(page)).toBeGreaterThan(0);

  await twapRadio(page, "Off").click();
  await expect(page).toHaveURL(/twap=off/);
  await expect.poll(() => twapPoints(page)).toBe(0);
  await expect(page.getByTestId("ohlc-twap")).toHaveCount(0);

  // The cookie reopens the same view from a bare URL.
  await page.goto("/");
  await expect(twapRadio(page, "Off")).toHaveAttribute("aria-checked", "true");
  await expect.poll(() => bars(page)).toBeGreaterThan(100);
  expect(await twapPoints(page)).toBe(0);
});

test("rolling TWAP starts after N bars", async ({ page }) => {
  await page.goto("/?symbol=BTCUSD&tf=1h");
  await expect.poll(() => bars(page)).toBeGreaterThan(100);

  await twapRadio(page, "20").click();
  await expect(page).toHaveURL(/twap=20/);
  await expect(page.getByTestId("ohlc-twap")).toContainText("TWAP 20");
  // Crypto never closes, so every bar counts: one point per bar after the 19-bar warm-up.
  await expect.poll(async () => (await bars(page)) - (await twapPoints(page))).toBe(19);
});

test("the live TWAP follows ticks", async ({ page }) => {
  await page.goto("/?symbol=BTCUSD&tf=5m&twap=20");
  const legend = page.getByTestId("ohlc-twap");
  await expect(legend).toBeVisible();
  const first = await legend.textContent();
  await expect.poll(() => legend.textContent(), { timeout: 15_000 }).not.toBe(first);
});

test("closed-market bars don't count for equities", async ({ page }) => {
  await page.goto("/?symbol=AAPL&tf=1h&twap=20");
  await expect.poll(() => bars(page)).toBeGreaterThan(100);
  await expect.poll(() => twapPoints(page)).toBeGreaterThan(0);
  // Most hours are outside 13:30–20:00 UTC on weekdays, so far fewer points than bars.
  expect(await twapPoints(page)).toBeLessThan((await bars(page)) / 2);
});
