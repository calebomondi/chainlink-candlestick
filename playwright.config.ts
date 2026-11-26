import { defineConfig, devices } from "@playwright/test";

const MOCK_PORT = 3100;
const CHAINLINK_PORT = 3200;
const FAKE_API_PORT = 4010;

/**
 * The same e2e suite runs twice:
 * - "mock": PRICE_PROVIDER=mock
 * - "chainlink-fake": the real Chainlink provider against tests/support/fake-chainlink.ts
 *
 * `npm run test:e2e` builds first; these servers only start the build.
 */
export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: true,
  retries: process.env.CI ? 2 : 0,
  use: { trace: "on-first-retry" },
  projects: [
    { name: "mock", use: { ...devices["Desktop Chrome"], baseURL: `http://localhost:${MOCK_PORT}` } },
    { name: "chainlink-fake", use: { ...devices["Desktop Chrome"], baseURL: `http://localhost:${CHAINLINK_PORT}` } },
  ],
  webServer: [
    {
      command: `npx tsx tests/support/fake-chainlink.ts ${FAKE_API_PORT}`,
      url: `http://127.0.0.1:${FAKE_API_PORT}/api/v1/groups`,
      // The fake answers 401 without a token; Playwright counts 401 as "up".
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
    },
    {
      command: `npx next start -p ${MOCK_PORT}`,
      url: `http://localhost:${MOCK_PORT}/api/groups`,
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
      env: { PRICE_PROVIDER: "mock" },
    },
    {
      command: `npx next start -p ${CHAINLINK_PORT}`,
      url: `http://localhost:${CHAINLINK_PORT}/api/groups`,
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
      env: {
        PRICE_PROVIDER: "chainlink",
        CHAINLINK_API_BASE: `http://127.0.0.1:${FAKE_API_PORT}`,
        CHAINLINK_USER_ID: "fake-user",
        CHAINLINK_API_KEY: "fake-key",
      },
    },
  ],
});
