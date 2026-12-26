import { defineConfig, devices } from "@playwright/test";

// Override these to run two suites at once (each needs its own ports and empty data directory).
const uiPort = process.env.AIUM_E2E_PORT ?? "5711";
const apiPort = process.env.AIUM_E2E_API_PORT ?? "8711";
const dataDir = process.env.AIUM_E2E_DATA_DIR ?? ".data-ui-qa";
// "chrome" or "msedge" uses the installed browser instead of the one Playwright downloads.
const channel = process.env.AIUM_E2E_CHANNEL;
const uiOrigin = `http://127.0.0.1:${uiPort}`;
const apiOrigin = `http://127.0.0.1:${apiPort}`;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  workers: 2,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  reporter: "list",
  use: {
    baseURL: uiOrigin,
    channel,
    trace: "retain-on-failure",
    // The specs written for the classic interface keep testing it; glass.spec.ts starts without this choice.
    storageState: { cookies: [], origins: [{ origin: uiOrigin, localStorage: [{ name: "aium.ui", value: "classic" }] }] },
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 1000 } } },
    { name: "laptop", use: { ...devices["Desktop Chrome"], viewport: { width: 1024, height: 768 } } },
    { name: "tablet", use: { ...devices["Desktop Chrome"], viewport: { width: 768, height: 1024 } } },
    { name: "mobile", use: { ...devices["Desktop Chrome"], viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
    { name: "compact", use: { ...devices["Desktop Chrome"], viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true } },
  ],
  webServer: [
    {
      command: `${process.platform === "win32" ? "\".\\.venv\\Scripts\\python.exe\"" : ".venv/bin/python"} -m ai_usage_monitor --data-dir ${dataDir} serve --port ${apiPort} --dev-origin ${uiOrigin} --no-collect`,
      cwd: "../backend",
      url: `${apiOrigin}/api/v1/health`,
      reuseExistingServer: false,
    },
    {
      command: `npm run dev -- --port ${uiPort}`,
      url: uiOrigin,
      env: { AIUM_BACKEND: apiOrigin },
      reuseExistingServer: false,
    },
  ],
});
