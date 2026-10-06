import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { _electron as electron, expect, test, type Page } from "@playwright/test";

const run = promisify(execFile);

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}. Run Test-SupadriveDesktopUi.ps1.`);
  return value;
}

async function runFixturePhase(phase: "UploadFixtures" | "AssertMount") {
  const { stdout } = await run("pwsh", [
    "-NoProfile", "-File",
    resolve(import.meta.dirname, "../../../scripts/windows/Test-SupadriveDesktopUi.ps1"),
    "-Phase", phase,
  ], { timeout: 120_000 });
  console.log(stdout.trim());
}

test("installed app signs in, connects a Space, and streams its files", async ({}, testInfo) => {
  test.skip(process.platform !== "win32", "This test needs the Windows installer and WinFsp.");
  const email = requiredEnv("SUPADRIVE_E2E_EMAIL");
  const apiLog = requiredEnv("SUPADRIVE_E2E_API_LOG");
  const app = await electron.launch({ executablePath: requiredEnv("SUPADRIVE_E2E_EXE"), timeout: 60_000 });
  let code = "";
  let tracing = false;
  let failed = false;
  let page: Page | undefined;
  try {
    // The warm Spotlight panel can open before the main window, so pick the main window by its page.
    const isMainWindow = (window: Page) => window.url().endsWith("/index.html");
    await expect.poll(() => app.windows().some(isMainWindow), { timeout: 60_000 }).toBe(true);
    page = app.windows().find(isMainWindow)!;
    const logOffset = (await readFile(apiLog, "utf8")).length;
    await page.getByRole("textbox", { name: "Email address", exact: true }).fill(email);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Verification code", exact: true })).toBeVisible();
    await expect.poll(async () => {
      const log = (await readFile(apiLog, "utf8")).slice(logOffset);
      code = log.split(/\r?\n/)
        .reverse()
        .find((line) => line.includes(`supadrive login code email=${email} code=`))
        ?.match(/ code=(\d{6})\b/)?.[1] ?? "";
      return code.length === 6;
    }, { message: "Console email delivered a login code", timeout: 30_000 }).toBe(true);
    await page.getByRole("textbox", { name: "Verification code", exact: true }).fill(code);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Name your workspace", exact: true })).toBeVisible();
    console.log("PASS: Installed app sign-in with console email");

    // Start tracing after sign-in so the one-time code is absent from trace actions and snapshots.
    await app.context().tracing.start({ screenshots: true, snapshots: true, sources: true });
    tracing = true;
    await page.getByPlaceholder("Design Team", { exact: true }).fill("CI Workspace");
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.getByPlaceholder("Shared media", { exact: true }).fill("CI Space");
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page.getByRole("button", { name: "Connect", exact: true })).toBeVisible();
    console.log("PASS: Workspace and Space creation in the app");

    await runFixturePhase("UploadFixtures");
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    await expect(page.getByRole("button", { name: /^CI Space/ })).toContainText("Connected");
    await expect(page.getByRole("button", { name: "docs", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "media", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "docs", exact: true }).click();
    await expect(page.getByRole("button", { name: "hello.txt", exact: true })).toBeVisible();
    console.log("PASS: Connected state and docs, media, and docs/hello.txt in the app");

    await runFixturePhase("AssertMount");
    await page.getByRole("button", { name: "Account", exact: true }).click();
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: "Spaces", exact: true }).and(page.locator(":not([data-sidebar])")).click();
    const space = page.getByRole("article").filter({ hasText: "CI Space" });
    await space.getByRole("button", { name: "Disconnect", exact: true }).click();
    await expect(space.getByRole("button", { name: "Connect", exact: true })).toBeVisible();
    console.log("PASS: Space disconnection in the app");
  } catch (error) {
    failed = true;
    await page?.screenshot({
      path: testInfo.outputPath("failure.png"),
      mask: [page.locator("form")],
    }).catch(() => {});
    if (error instanceof Error && code) {
      error.message = error.message.replaceAll(code, "[redacted]");
      error.stack = error.stack?.replaceAll(code, "[redacted]");
    }
    throw error;
  } finally {
    try {
      if (tracing) {
        await app.context().tracing.stop(failed ? { path: testInfo.outputPath("trace.zip") } : {});
      }
    } finally {
      await app.close();
    }
  }
});
