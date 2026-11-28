import { JourneyFailure } from "../../src/verdict.mjs";

export const contextOptions = { viewport: { width: 412, height: 820 } };

export async function deploymentId({ appUrl }) {
  const response = await fetch(new URL("/build", appUrl), { signal: AbortSignal.timeout(5_000) });
  if (!response.ok) throw new Error(`Could not read the settings deployment (HTTP ${response.status})`);
  return (await response.json()).deployment;
}

export async function prepare({ page, appUrl, identifier }) {
  const url = new URL(appUrl);
  url.searchParams.set("identity", identifier);
  const response = await page.goto(url.href);
  if (!response?.ok()) throw new Error("Settings page could not load");
  await page.waitForFunction(() => document.body.dataset.flagsStatus !== "loading");
  if (await page.locator("body").getAttribute("data-flags-status") !== "ready") {
    throw new Error("Settings page could not load flag values");
  }
}

export async function readFlags({ page }) {
  return page.evaluate(() => window.settingsFlags);
}

export async function run({ page }) {
  const displayName = "Taylor";
  const input = page.getByRole("textbox", { name: "Display name" });
  const save = page.getByRole("button", { name: "Save settings" });
  if (!await input.isVisible() || !await save.isVisible() || !await save.isEnabled()) {
    throw new JourneyFailure("The settings form is unavailable");
  }
  await input.fill(displayName);
  await save.click();
  if (!await page.getByText(`Saved settings for ${displayName}`, { exact: true }).isVisible()) {
    throw new JourneyFailure("Saving settings did not show the saved name");
  }
}
