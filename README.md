# Toggle staging gate

Feature flags can break a user flow when settings interact in ways a team did not test. Toggle runs a real browser journey after a Flagsmith change and holds promotion when it finds a regression or cannot verify the result.

With ten Boolean flags, **6 pairwise cases** cover every two-flag setting. Exhaustive testing would take **1,024 cases**.

Demo video — link pending.

## Use it with your own app

1. **Connect Flagsmith.** Copy `.env.example` to `.env`, set the Flagsmith URL and Staging keys, and generate separate values for `WEBHOOK_SECRET` and `GATE_TOKEN`. Tag 1–10 Boolean flags with `toggle-gate` or your configured `FLAG_TAG`.
2. **Copy the journey template.** Start with [`examples/settings`](examples/settings), especially [`journey.mjs`](examples/settings/journey.mjs). Adapt it to pass the test identity to your app, read the flags your app received, and perform a user journey. Set `APP_URL` to your staging app and `JOURNEY_MODULE` to your module's path from the repo root. Adjust its relative `JourneyFailure` import if you move the file.
3. **Run the gate.** Run `npm ci`, `npx playwright install chromium`, and `npm start`. In a second terminal, run `npm run gate -- baseline` and wait for the baseline job to finish. Change one tagged Boolean flag in Staging, then run `npm run gate -- run` and open the report URL it prints.

The gate supports 1–10 tagged Boolean flags. If it discovers 11, it reports **Inconclusive** with `Expected 1–10 tagged Boolean flags, found 11`, skips case planning and coverage, and holds promotion. The pairwise case count varies with the number of flags. Every supported suite also runs the previous and candidate baselines. Coverage is computed per run from the tagged catalog and the pairwise cases with verified flags.

| Tagged Boolean flags | Pairwise cases | Possible pair settings |
| --- | --- | --- |
| 4 | 5 | 24 |
| 10 | 6 | 180 |

## Start locally

Requires Docker Compose v2 and Node.js 20.18 or newer. Use a dedicated Flagsmith project with standard identities and disabled flags visible. The setup binds Flagsmith and the report to your machine's loopback interface.

```sh
cp .env.example .env
docker compose up -d flagsmith flagsmith-worker
```

1. Open [Flagsmith](http://localhost:8000). On a fresh install, select **Get Started** and complete onboarding to create the local admin account and organization. Then create a project and an environment named **Staging**.
2. Set `FLAGSMITH_ENVIRONMENT_KEY` in `.env` from that environment's settings. Create an organization API key in **API Access** and set `FLAGSMITH_MANAGEMENT_KEY`. Generate two separate secrets with `openssl rand -hex 32` and set `WEBHOOK_SECRET` and `GATE_TOKEN`.
3. Start the gate, seed the sample flags, and capture their initial values.

```sh
docker compose up -d --build toggle-runner
npm run seed
npm run gate -- baseline
npm run gate -- job <baseline-job-id>
```

4. Register an **Environment Change** webhook in staging. Use `http://toggle-runner.test:3100/webhooks/flagsmith` and the same signing secret from `.env`. The equivalent command for this local project is `npm run seed -- --webhook`. Compose resolves `toggle-runner.test` inside its network and allows that exact host in Flagsmith's webhook validation.
5. Switch `compact_layout` on in staging and wait for a report. Switch it off and confirm a second delivery. The runner logs the environment ID, flag, old and new values when supplied, and event timestamp for each accepted delivery.

```sh
docker compose logs --tail=50 toggle-runner flagsmith-worker
npm run gate -- status
```

Open the [run report](http://127.0.0.1:3100). Queued and running suites appear immediately with a link to their progress. A completed ten-flag suite has two baseline rows and six pairwise rows. If a run is still in progress when the second flip arrives, the earlier report holds promotion and the queue processes the newer change.

### Reproduce the mobile regression

The sample uses `compact_layout` and `sticky_footer` plus eight fixture flags. If an older sample still has `gate_fixture_9` tagged, remove only its suite tag before reseeding the dedicated local sample. Leave the old flag in place.

1. On the fixed build, set `compact_layout` on and `sticky_footer` off in local Staging. Wait for active jobs to finish, then capture the baseline with `npm run gate -- baseline` and wait for that job to finish.
2. Switch builds with `SAMPLE_DEPLOYMENT=buggy docker compose up -d --build toggle-runner`. Wait for the [build endpoint](http://127.0.0.1:3100/sample/build) to identify the buggy build.
3. Enable `sticky_footer` and let the webhook run finish. At the mobile viewport, the sticky footer covers **Create account** when both flags are on. Open the regression report to inspect the confirmed pair, screenshot, and trace. Replay its failing case before switching builds.
4. Start the fixed runner with `SAMPLE_DEPLOYMENT=fixed docker compose up -d --no-deps toggle-runner`. With the flag values still set, run `npm run gate -- run` to retest the same change. The default sample deployment is fixed.

If you turn on `compact_layout` while the buggy build is running, that run can already report **Regression** with `sticky_footer` still off in Staging. A pairwise case can enable both flags for its test identity.

### Manual trigger

When the webhook is unavailable, capture the baseline, change exactly one tagged Boolean flag in the dashboard, then run:

```sh
npm run gate -- run
npm run gate -- job <job-id>
```

The worker reads the same Management API as the webhook path. A manual run can retest the last recorded transition after an app deployment if the current flag snapshot still matches.

### Replay and promotion

```sh
npm run gate -- replay <run-id> <case-id>
npm run gate -- status
```

Use the case ID shown in the report. Replay uses a fresh identity and the saved assignments on the current app deployment. It shows **Reproduced** when the same verified failure returns and **Not reproduced** otherwise. The case row shows the saved flags, whether the runner verified them, and any failure evidence. Unverified flags leave the replay without evidence for a conclusion about the original failure. Open traces locally with `npx playwright show-trace trace.zip` after downloading the trace and installing the project's dependencies.

| Verdict | Promotion |
| --- | --- |
| Pass | Both baselines and all planned pairwise cases passed with the expected flags on the current deployment and snapshot. |
| Regression | A verified assertion failure reproduced, and the same case passed after reverting only the changed flag. Promotion is held. |
| Inconclusive | The prior baseline failed, evidence was missing or unstable, the deployment or snapshot is stale, or the catalog is outside the supported flag count. Promotion is held. |

`GET /promotion` returns HTTP 200 for a current pass and 409 for a hold. Its JSON includes the run ID, deployment, and snapshot fingerprint. Callers can supply `?deployment=<id>&snapshot=<fingerprint>` to require the exact tested versions. The report keeps historical run results. A replay leaves the promotion decision with the latest full suite.

## Connect a staging app

Set `APP_URL` and `JOURNEY_MODULE` together. For a custom module outside the Docker image, run the gate with Node on the host or add the module to your runner image. Use a staging fixture that accepts a throwaway Flagsmith identifier and reads flags through the same path the app uses for the journey. The included [signup sample](src/sample.mjs) uses Flagsmith's SDK API and exercises a form without persisting data.

| Journey export | Contract |
| --- | --- |
| `deploymentId({ appUrl })` | Fetch and return the live app's immutable deployment identifier. |
| `prepare({ page, context, appUrl, identifier })` | Attach the throwaway identifier to the app's session and wait for flags to load. |
| `readFlags({ page, context, appUrl, identifier })` | Return the Boolean settings the app received, keyed by flag name. |
| `run({ page, context, appUrl, identifier })` | Execute the single journey. Throw `JourneyFailure` from `src/verdict.mjs` for a meaningful, stable assertion failure. Infrastructure errors and timeouts are inconclusive. |
| `cleanup({ page, context, appUrl, identifier })` | Optionally remove any synthetic app data created by the case. |
| `contextOptions` | Optional Playwright browser context options. |

### Run the settings example

The [settings journey](examples/settings/journey.mjs) uses the Flagsmith values served to the browser. It fills a display name, saves the form, and checks the confirmation. The fixture keeps the name only in the browser session.

```sh
docker compose -f compose.yaml -f examples/settings/compose.yaml up -d --no-deps --build toggle-runner
npm run gate -- run
```

The Compose override supplies `APP_URL` and `JOURNEY_MODULE` and starts the settings app alongside the gate. The manual run can use the last recorded Boolean transition if the snapshot still matches. Otherwise, capture a baseline and change one tagged Boolean in local Staging. Wait for its webhook report if delivery is configured. Run `docker compose up -d --no-deps toggle-runner` when you want to return to the signup fixture.

For a host-run gate with an existing Flagsmith instance, set its URL and keys in `.env`, run `npm ci` and `npx playwright install chromium`, then run `npm start`. Configure the webhook URL reachable from the instance's task processor. The webhook receiver verifies an HMAC-SHA256 signature over the raw body. The runner uses the Management API for discovery and per-identity overrides. Only the seed command creates project flags and registers a webhook.

Run one worker per data directory. Reports and artifacts are stored in `.toggle` for a host run, or the `results` Docker volume for Compose. Keep that directory and the report endpoint within the same trusted staging network since traces may include staging page content. Pairwise coverage targets interactions between two tagged Boolean settings. Dependencies on three or more settings and behavior outside the configured journey are outside that coverage.

## Checks

```sh
npm test
docker compose --env-file .env.example config --no-env-resolution --quiet
```

The tests exercise signed deliveries, deduplication, Management API request shapes and discovery retries, pairwise coverage, browser case lifecycle, failure attribution, replay labels, and stale verdict handling with test doubles.

After seeding the sample and registering its webhook, run `npm run smoke` for a live check. It flips `compact_layout` in the local Staging environment, waits for the webhook-triggered suite, restores the flag, and waits for the second suite. Both runs must verify all 180 settings and pass the promotion check. Use a dedicated local Staging environment and let active jobs finish before starting the check.

In two earlier smoke attempts, both webhooks arrived and the second suite failed at the snapshot read with `fetch failed`. During the live flag-count checks, two discovery reads reported `UND_ERR_SOCKET: other side closed` and recovered on retry. A transient socket closure is a likely explanation for the earlier failures. Their exact cause remains unconfirmed.

The runner retries recognized transient transport errors on snapshot and discovery GETs at most twice, after 100 ms and 250 ms. It logs redacted cause details for each failed attempt. If the errors persist through the final attempt, the suite reports **Inconclusive** with the cause and holds promotion.

After the mitigation, the first two live smoke checks passed both suites. The third reached Playwright in both suites, but a Flagsmith POST returned HTTP 500 during the second suite and left one case unverified. The gate reported **Inconclusive** and held promotion. The retry policy applies only to discovery GETs.

[Flagsmith Docker guide](https://docs.flagsmith.com/deployment-self-hosting/hosting-guides/docker) · [Flagsmith Management API](https://docs.flagsmith.com/integrating-with-flagsmith/flagsmith-api-overview/management-api) · [Playwright Trace Viewer](https://playwright.dev/docs/trace-viewer)
