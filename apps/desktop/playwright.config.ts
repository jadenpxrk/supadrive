import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "windows-app.spec.ts",
  outputDir: process.env.SUPADRIVE_E2E_OUTPUT ?? "../../.build/windows-ui-results",
  workers: 1,
  retries: 0,
  timeout: 240_000,
  expect: { timeout: 60_000 },
  reporter: "list",
});
