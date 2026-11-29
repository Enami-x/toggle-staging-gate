import { JourneyFailure } from "./verdict.mjs";

export const sampleFlagNames = ["compact_layout", "sticky_footer", ...Array.from({ length: 8 }, (_, index) => `gate_fixture_${index + 1}`)];

export function samplePage(variant = "fixed") {
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Create your account · Milepost</title>
<style>
  :root {
    color-scheme: light;
    --canvas: #f3f1eb;
    --paper: #fbfaf7;
    --ink: #272621;
    --muted: #57564b;
    --green: #21442d;
    --line: #ddd9ce;
    --footer-height: 64px;
    font: 16px/1.5 system-ui, -apple-system, sans-serif;
  }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  body {
    margin: 0; min-height: 100vh; min-height: 100svh; display: grid; align-items: center;
    padding: clamp(24px, 4vw, 58px); color: var(--ink); background: var(--canvas);
  }
  .signup {
    width: min(100%, 480px); margin: 0 auto;
    border: 1px solid var(--line); border-radius: 20px;
    background: var(--paper); box-shadow: 0 16px 48px #332f2012, 0 2px 8px #332f200d;
  }
  .account {
    display: flex; flex-direction: column; gap: 36px;
    padding: clamp(30px, 4vw, 48px);
  }
  .brand {
    display: flex; align-items: center; gap: 13px;
    color: var(--green); font-size: 29px; font-weight: 750; letter-spacing: -.055em;
  }
  .brand-mark {
    position: relative; flex: none; display: block; overflow: hidden;
    width: 44px; height: 44px; border-radius: 12px; background: var(--green);
  }
  .brand-mark::before, .brand-mark::after { content: ""; position: absolute; background: var(--paper); }
  .brand-mark::before {
    inset: 8px 7px 13px;
    clip-path: polygon(0 100%, 22% 53%, 13% 53%, 36% 14%, 53% 48%, 72% 0, 97% 52%, 85% 52%, 100% 100%);
  }
  .brand-mark::after {
    inset: 25px 5px 0;
    clip-path: polygon(31% 0, 63% 0, 85% 33%, 51% 57%, 26% 100%, 0 100%, 28% 55%, 55% 32%);
  }
  h1 {
    margin: 0; max-width: 11ch; font-size: clamp(44px, 5vw, 54px);
    font-family: Georgia, "Times New Roman", serif; font-weight: 700;
    letter-spacing: -.055em; line-height: .98;
  }
  .description { margin: 16px 0 0; color: var(--muted); font-size: clamp(15px, 1.4vw, 17px); }
  .signup-form { margin-top: 38px; display: grid; gap: 20px; }
  [data-compact=true] .signup-form { margin-top: 30px; gap: 14px; }
  .field { display: grid; gap: 8px; }
  label { font-size: 15px; font-weight: 650; }
  input, button { width: 100%; border-radius: 10px; font: inherit; }
  input {
    min-height: 54px; padding: 0 15px; border: 1px solid #969588;
    color: var(--ink); background: #fff; font-size: 16px;
  }
  input::placeholder { color: #646358; }
  input:focus-visible, button:focus-visible { outline: 3px solid #547b50; outline-offset: 3px; }
  button {
    position: relative; min-height: 54px; padding: 12px 44px;
    border: 1px solid transparent; color: white; background: var(--green);
    font-size: 16px; font-weight: 700; cursor: pointer;
  }
  button:hover { background: #173520; }
  .arrow {
    position: absolute; top: 50%; right: 19px; width: 16px; height: 2px;
    transform: translateY(-50%); background: currentColor;
  }
  .arrow::after {
    content: ""; position: absolute; right: 0; top: -4px; width: 8px; height: 8px;
    border-top: 2px solid; border-right: 2px solid; transform: rotate(45deg);
  }
  .status { margin: 28px 0 0; padding: 14px 16px; border: 1px solid var(--line); border-radius: 10px; color: var(--muted); }
  .confirmation { border-color: #c3d7c1; background: #e9f1e4; color: #234230; }
  .privacy {
    position: sticky; bottom: 0; z-index: 2; margin-top: auto; padding-top: 16px;
    border-top: 1px solid var(--line); color: var(--muted); background: var(--paper); font-size: 14px;
  }
  @media (max-width: 760px) {
    body { display: block; padding: 0; background: var(--paper); }
    body[data-sticky=true] { padding-bottom: var(--footer-height); }
    .signup { border: 0; border-radius: 0; box-shadow: none; }
    .account { gap: clamp(36px, 8vh, 62px); padding: 32px 24px; }
    .brand { font-size: 25px; gap: 10px; }
    .brand-mark { width: 38px; height: 38px; border-radius: 10px; }
    .brand-mark::before { inset: 7px 6px 11px; }
    .brand-mark::after { inset: 22px 4px 0; }
    h1 { font-size: clamp(43px, 12vw, 57px); }
    .description { margin-top: 12px; }
    .signup-form { margin-top: 26px; gap: 18px; }
    [data-compact=true] .signup-form { margin-top: 22px; gap: 13px; }
    input, button { min-height: 50px; }
    .privacy {
      position: fixed; inset: auto 0 0; display: flex; align-items: center;
      min-height: var(--footer-height); padding: 0 max(24px, calc((100vw - 492px) / 2));
    }
  }
  @media (max-width: 600px) {
    [data-sample-build=buggy][data-compact=true][data-sticky=true] .signup-form button {
      position: fixed;
      inset: auto 24px 34px;
      z-index: 1; width: auto;
    }
  }
</style>
<body data-sample-build="${variant}">
<main class="signup">
  <section class="account" aria-labelledby="signup-heading">
    <div class="brand"><span class="brand-mark" aria-hidden="true"></span>Milepost</div>
    <div class="intro">
      <h1 id="signup-heading">Create your account</h1>
      <p class="description">Start planning your next outdoor trip.</p>
      <p class="status" id="loading" role="status">Getting your signup form ready…</p>
      <form class="signup-form" hidden>
        <div class="field">
          <label for="email">Email address</label>
          <input id="email" name="email" type="email" autocomplete="email" placeholder="you@example.com" required>
        </div>
        <button type="submit">Create account <span class="arrow" aria-hidden="true"></span></button>
      </form>
      <p class="status confirmation" id="confirmation" role="status" tabindex="-1" hidden>Signup received</p>
    </div>
    <footer class="privacy" id="signup-footer" hidden>Your signup is private.</footer>
  </section>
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
    document.body.dataset.compact = flags.compact_layout === true;
    document.body.dataset.sticky = flags.sticky_footer === true;
    document.querySelector('#signup-footer').hidden = flags.sticky_footer !== true;
    form.hidden = false;
    loading.hidden = true;
    form.addEventListener('submit', event => {
      event.preventDefault();
      form.hidden = true;
      confirmation.hidden = false;
      confirmation.focus();
    });
    window.toggleSampleFlags = flags;
  } catch {
    loading.textContent = 'Staging settings are unavailable.';
    document.body.dataset.flagsError = 'true';
  }
</script>
</body>
</html>`;
}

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
  await page.getByLabel("Email address", { exact: true }).fill(`${identifier}@example.test`);
  const submit = page.getByRole("button", { name: "Create account", exact: true });
  if (!await submit.isVisible() || !await submit.isEnabled()) {
    throw new JourneyFailure("Submit is hidden or disabled");
  }
  await submit.scrollIntoViewIfNeeded();
  const reachable = await submit.evaluate(button => {
    const bounds = button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2));
  });
  if (!reachable) throw new JourneyFailure("Submit is covered and cannot be clicked");
  await submit.click();
  if (!await page.getByText("Signup received", { exact: true }).isVisible()) {
    throw new JourneyFailure("Submitting the signup did not show the confirmation");
  }
}
