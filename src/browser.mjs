import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { allFlagsMatch, JourneyFailure } from "./verdict.mjs";

const chromium = async () => (await import("playwright")).chromium.launch();

export function browserCases({ flagsmith, fixture, appUrl, activeIdentities, store, launchBrowser = chromium }) {
  let browser;

  return async function runCase(testCase, catalog, directory, deployment) {
    const result = { ...testCase, status: "inconclusive", verified: false };
    const identifier = `toggle-gate-${randomUUID()}`;
    const identity = { identifier };
    const featureIds = new Map(catalog.map(flag => [flag.name, flag.id]));
    let context;
    let page;
    let traceStarted = false;
    const cleanupErrors = [];
    let trackedIdentity = false;

    try {
      if (await fixture.deploymentId({ appUrl }) !== deployment) throw new Error("App deployment changed before this case");
      store.state.identities.push(identity);
      trackedIdentity = true;
      store.save();
      identity.id = await flagsmith.createIdentity(identifier);
      store.save();
      for (const [flag, enabled] of Object.entries(testCase.flags)) {
        const feature = featureIds.get(flag);
        if (feature == null) throw new Error(`Flag ${flag} is missing from the current catalog`);
        await flagsmith.setOverride(identity.id, feature, enabled);
      }
      activeIdentities.add(identifier);
      if (!browser?.isConnected()) browser = await launchBrowser();
      context = await browser.newContext(fixture.contextOptions);
      context.setDefaultTimeout(5_000);
      context.setDefaultNavigationTimeout(12_000);
      await context.tracing.start({ screenshots: true, snapshots: true, sources: false });
      traceStarted = true;
      page = await context.newPage();
      const input = { page, context, appUrl, identifier };
      await fixture.prepare(input);
      const observed = await fixture.readFlags(input);
      result.observed = Object.fromEntries(Object.keys(testCase.flags)
        .filter(name => observed != null && Object.hasOwn(observed, name))
        .map(name => [name, observed[name]]));
      result.verified = allFlagsMatch(testCase.flags, result.observed);
      if (!result.verified) throw new Error("App did not serve the expected Boolean settings");

      await fixture.run(input);
      result.status = "passed";
    } catch (error) {
      result.status = result.verified && error instanceof JourneyFailure ? "failed" : "inconclusive";
      result.error = error.message;
    } finally {
      if (result.status !== "passed" && context) {
        const artifacts = join(directory, testCase.id);
        if (page) {
          try {
            await mkdir(artifacts, { recursive: true, mode: 0o700 });
            await page.screenshot({ path: join(artifacts, "failure.png"), timeout: 5_000 });
            result.screenshot = `${testCase.id}/failure.png`;
          } catch (error) {
            result.evidenceError = `Screenshot: ${error.message}`;
          }
        }
        if (traceStarted) {
          try {
            await mkdir(artifacts, { recursive: true, mode: 0o700 });
            await context.tracing.stop({ path: join(artifacts, "trace.zip") });
            result.trace = `${testCase.id}/trace.zip`;
          } catch (error) {
            result.evidenceError = [result.evidenceError, `Trace: ${error.message}`].filter(Boolean).join(". ");
          }
        }
      }
      if (page && fixture.cleanup) {
        try {
          await fixture.cleanup({ page, context, appUrl, identifier });
        } catch (error) {
          cleanupErrors.push(`App cleanup failed: ${error.message}`);
        }
      }
      try {
        await context?.close();
      } catch (error) {
        cleanupErrors.push(`Browser cleanup failed: ${error.message}`);
      }
      activeIdentities.delete(identifier);
      if (trackedIdentity) {
        try {
          await flagsmith.deleteIdentity(identity.id, identifier);
          store.state.identities = store.state.identities.filter(item => item !== identity);
          store.save();
        } catch (error) {
          cleanupErrors.push(`Identity cleanup failed (${identifier}): ${error.message}`);
        }
      }
      if (cleanupErrors.length) {
        result.cleanupErrors = cleanupErrors;
        result.status = "inconclusive";
      }
    }
    return result;
  };
}
