# Toggle staging gate

Toggle checks what a Boolean flag change does to one staging journey. A signed Flagsmith webhook queues a suite. The runner reads the previous and candidate settings, discovers tagged flags through the Management API, and verifies what the app actually receives for each Playwright case. With ten tagged flags, six pairwise cases cover all 180 two-flag assignments. The suite also runs the previous and candidate baselines.

## Start locally

Requires Docker Compose v2 and Node.js 20.18 or newer. Use a dedicated Flagsmith project with standard identities and disabled flags visible. The setup binds Flagsmith and the report to your machine's loopback interface.

```sh
cp .env.example .env
docker compose up -d flagsmith flagsmith-worker
```

1. Open [Flagsmith](http://localhost:8000) and create an organization, project, and staging environment.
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
docker compose logs -f toggle-runner flagsmith-worker
npm run gate -- status
```

Open the [run report](http://127.0.0.1:3100). Queued and running suites appear immediately with a link to their progress. A completed ten-flag suite has two baseline rows and six pairwise rows. If a run is still in progress when the second flip arrives, the earlier report holds promotion and the queue processes the newer change.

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

Use the case ID shown in the report. Replay uses a fresh identity and the saved assignments on the current app deployment. Failure evidence is linked from the case row. Open traces locally with `npx playwright show-trace trace.zip` after downloading the trace and installing the project's dependencies.

| Verdict | Promotion |
| --- | --- |
| Pass | Both baselines and all planned pairwise cases passed with the expected flags on the current deployment and snapshot. |
| Regression | A verified assertion failure reproduced, and the same case passed after reverting only the changed flag. Promotion is held. |
| Inconclusive | The prior baseline failed, evidence was missing or unstable, or the deployment or snapshot is stale. Promotion is held. |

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

For a host-run gate with an existing Flagsmith instance, set its URL and keys in `.env`, run `npm ci` and `npx playwright install chromium`, then run `npm start`. Configure the webhook URL reachable from the instance's task processor. The webhook receiver verifies an HMAC-SHA256 signature over the raw body. The runner uses the Management API for discovery and per-identity overrides. Only the seed command creates project flags and registers a webhook.

Run one worker per data directory. Reports and artifacts are stored in `.toggle` for a host run, or the `results` Docker volume for Compose. Keep that directory and the report endpoint within the same trusted staging network since traces may include staging page content. Pairwise coverage targets interactions between two tagged Boolean settings. Dependencies on three or more settings and behavior outside the configured journey are outside that coverage.

## Checks

```sh
npm test
docker compose --env-file .env.example config --no-env-resolution --quiet
```

The tests exercise signed deliveries, deduplication, Management API request shapes, pairwise coverage, browser case lifecycle, failure attribution, replay, and stale verdict handling with test doubles.

After seeding the sample and registering its webhook, run `npm run smoke` for a live check. It flips `compact_layout` in the local Staging environment, waits for the webhook-triggered suite, restores the flag, and waits for the second suite. Both runs must verify all 180 settings and pass the promotion check. Use a dedicated local Staging environment and let active jobs finish before starting the check.

[Flagsmith Docker guide](https://docs.flagsmith.com/deployment-self-hosting/hosting-guides/docker) · [Flagsmith Management API](https://docs.flagsmith.com/integrating-with-flagsmith/flagsmith-api-overview/management-api) · [Playwright Trace Viewer](https://playwright.dev/docs/trace-viewer)
