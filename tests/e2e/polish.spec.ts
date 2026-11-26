import { expect, test, type Page } from "@playwright/test";

const bars = (page: Page) => page.getByTestId("chart").getAttribute("data-bars").then(Number);

async function dragRight(page: Page, px: number) {
  const box = (await page.getByTestId("chart").boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + 100, y);
  await page.mouse.down();
  await page.mouse.move(box.x + 100 + px, y, { steps: 10 });
  await page.mouse.up();
}

test("scrolling back loads older bars", async ({ page }) => {
  await page.goto("/?symbol=BTCUSD&tf=4h");
  await expect.poll(() => bars(page)).toBeGreaterThan(100);
  const initial = await bars(page);

  // Pan towards older bars until the lazy loader kicks in.
  for (let i = 0; i < 12 && (await bars(page)) === initial; i++) {
    await dragRight(page, 700);
    await page.waitForTimeout(150);
  }
  await expect.poll(() => bars(page)).toBeGreaterThan(initial);
});

test("prepending older bars doesn't move the view", async ({ page }) => {
  // Hold older-history responses so we can see what's under the cursor before they land.
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => (release = r));
  await page.route(/\/api\/candles\?.*from=/, async (route) => {
    await gate;
    await route.continue();
  });

  await page.goto("/?symbol=ETHUSD&tf=4h");
  await expect.poll(() => bars(page)).toBeGreaterThan(100);
  const initial = await bars(page);
  for (let i = 0; i < 12; i++) {
    await dragRight(page, 700);
    if (await page.getByText("Loading older bars…").isVisible()) break;
  }
  await expect(page.getByText("Loading older bars…")).toBeVisible();

  const box = (await page.getByTestId("chart").boundingBox())!;
  const hoverAt = async (dx: number) => {
    await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2);
    await expect(page.getByTestId("ohlc")).toHaveAttribute("data-hovering", "true");
    return page.getByTestId("ohlc").textContent();
  };
  const before = await hoverAt(0);

  release();
  await expect.poll(() => bars(page)).toBeGreaterThan(initial);
  await hoverAt(1); // nudge so the crosshair re-reads the bar under the pointer
  expect(await hoverAt(0)).toBe(before);
});

test("OHLC legend follows the crosshair and falls back to the live bar", async ({ page }) => {
  await page.goto("/?symbol=ETHUSD&tf=1h");
  await expect.poll(() => bars(page)).toBeGreaterThan(100);
  const legend = page.getByTestId("ohlc");
  await expect(legend).toHaveAttribute("data-hovering", "false");
  await expect(legend).toContainText(/O [\d,.]+\s*H [\d,.]+\s*L [\d,.]+\s*C [\d,.]+/);

  const box = (await page.getByTestId("chart").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await expect(legend).toHaveAttribute("data-hovering", "true");
  await page.mouse.move(box.x + box.width / 2, box.y - 30); // leave the chart
  await expect(legend).toHaveAttribute("data-hovering", "false");
});

test("reopens the last viewed symbol and timeframe", async ({ page }) => {
  await page.goto("/?symbol=SOLUSD&tf=1h");
  await page.getByRole("radio", { name: "4H", exact: true }).click();
  await expect(page).toHaveURL(/tf=4h/);
  await page.goto("/");
  await expect(page.getByRole("button", { name: /SOLUSD/ })).toBeVisible();
  await expect(page.getByRole("radio", { name: "4H", exact: true })).toHaveAttribute("aria-checked", "true");
});

test("shows the change since the session open", async ({ page }) => {
  await page.goto("/?symbol=BTCUSD&tf=15m");
  await expect(page.getByTestId("last-price")).toContainText(/[+−]?\d+\.\d{2}% today/);
});

test("refetches the official bars ~70s after each bar closes", async ({ page }) => {
  // Load 10s after a 5m bar closed (15:00), then fast-forward through the next close.
  await page.clock.install({ time: new Date("2025-06-11T15:00:10Z") });
  const tailFroms: number[] = [];
  page.on("request", (r) => {
    const url = new URL(r.url());
    if (url.pathname === "/api/candles" && url.searchParams.has("from") && !url.searchParams.has("to")) {
      tailFroms.push(Number(url.searchParams.get("from")));
    }
  });
  const at = (iso: string) => Date.parse(iso) / 1000;

  await page.goto("/?symbol=BTCUSD&tf=5m");
  await expect.poll(() => bars(page)).toBeGreaterThan(0);

  // The 15:00 close is reconciled at 15:01:10, refetching from two bars back.
  await page.clock.runFor(50_000); // 15:01:00
  expect(tailFroms).toEqual([]);
  await page.clock.runFor(15_000); // 15:01:15
  await expect.poll(() => tailFroms).toEqual([at("2025-06-11T14:50:00Z")]);

  // Nothing more until the 15:05 close + 70s.
  await page.clock.runFor(4 * 60_000 + 50_000); // 15:06:05
  expect(tailFroms).toHaveLength(1);
  await page.clock.runFor(10_000); // 15:06:15
  await expect.poll(() => tailFroms).toEqual([at("2025-06-11T14:50:00Z"), at("2025-06-11T14:55:00Z")]);
});
