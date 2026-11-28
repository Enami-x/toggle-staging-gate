import { JourneyFailure } from "./verdict.mjs";

export const samplePage = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sample staging app</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; font: 16px system-ui; color: #1d2825; background: #f4f6f0; }
  main { max-width: 34rem; margin: 10vh auto; padding: 1.5rem; }
  form { display: grid; gap: .75rem; padding: 1.5rem; background: white; border: 1px solid #c8d1c4; border-radius: .75rem; }
  [data-compact=true] form { gap: .45rem; padding: 1rem; }
  input, button { font: inherit; padding: .65rem; border-radius: .35rem; border: 1px solid #88988b; }
  button { background: #164c36; color: white; cursor: pointer; }
</style>
<main>
  <h1>Staging signup</h1>
  <p id="loading" role="status">Loading staging settings</p>
  <form hidden style="display:none">
    <label for="email">Email</label>
    <input id="email" type="email" required>
    <button>Submit</button>
  </form>
  <p id="confirmation" hidden>Signup received</p>
</main>
<script type="module">
  const form = document.querySelector('form');
  const loading = document.querySelector('#loading');
  const confirmation = document.querySelector('#confirmation');
  try {
    const search = new URLSearchParams(location.search);
    const response = await fetch('/sample/flags?' + new URLSearchParams({ identity: search.get('identity') || '' }));
    if (!response.ok) throw new Error('Flagsmith evaluation failed');
    const flags = await response.json();
    window.toggleSampleFlags = flags;
    document.body.dataset.compact = flags.compact_layout === true;
    form.style.display = '';
    form.hidden = false;
    loading.hidden = true;
    form.addEventListener('submit', event => {
      event.preventDefault();
      confirmation.hidden = false;
    });
  } catch {
    loading.textContent = 'Staging settings are unavailable.';
    document.body.dataset.flagsError = 'true';
  }
</script>
</html>`;

export const contextOptions = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

export async function deploymentId({ appUrl }) {
  const response = await fetch(new URL("/sample/build", appUrl), {
    cache: "no-store", signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) throw new Error(`Could not read app build (HTTP ${response.status})`);
  return (await response.json()).deployment;
}

export async function prepare({ page, appUrl, identifier }) {
  const url = new URL("/sample", appUrl);
  url.searchParams.set("identity", identifier);
  const response = await page.goto(url.href);
  if (!response?.ok()) throw new Error("Sample app could not load");
  await page.waitForFunction(() => window.toggleSampleFlags || document.body.dataset.flagsError);
}

export async function readFlags({ page }) {
  return page.evaluate(() => window.toggleSampleFlags);
}

export async function run({ page, identifier }) {
  await page.getByLabel("Email").fill(`${identifier}@example.test`);
  await page.getByRole("button", { name: "Submit" }).click();
  if (!await page.getByText("Signup received", { exact: true }).isVisible()) {
    throw new JourneyFailure("Submitting the signup did not show the confirmation");
  }
}
