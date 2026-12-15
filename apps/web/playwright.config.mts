import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { defineConfig, devices } from "@playwright/test";

const webRoot = resolve(import.meta.dirname);
const repositoryRoot = resolve(webRoot, "../..");
const apiRoot = resolve(repositoryRoot, "apps/api");
const fixtureRoot = resolve(webRoot, "e2e/fixtures");
const apiURL = "http://127.0.0.1:8080";
const webURL = "http://127.0.0.1:3000";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL: webURL,
    trace: "retain-on-failure",
    ...devices["Desktop Chrome"],
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    {
      command: "go run .",
      cwd: apiRoot,
      url: `${apiURL}/healthz`,
      timeout: 120_000,
      reuseExistingServer: false,
      env: {
        API_ADDR: ":8080",
        ALERT_DB_PATH: resolve(tmpdir(), `basis-playwright-${randomUUID()}.sqlite`),
        BASIS_DATA_FILE: resolve(fixtureRoot, "real-starter.json"),
        BASIS_FILL_DATA_FILE: resolve(fixtureRoot, "real-starter-fills.json"),
        PAIR_REGISTRY_FILE: resolve(repositoryRoot, "config/pairs.json"),
        CORS_ORIGIN: webURL,
        GOCACHE: resolve(tmpdir(), "basis-playwright-go-build"),
        GOMODCACHE: resolve(tmpdir(), "basis-playwright-go-mod"),
      },
    },
    {
      command: "node .next/standalone/apps/web/server.js",
      cwd: webRoot,
      url: webURL,
      timeout: 120_000,
      reuseExistingServer: false,
      env: { NEXT_PUBLIC_API_URL: apiURL, PORT: "3000", HOSTNAME: "127.0.0.1" },
    },
  ],
});
