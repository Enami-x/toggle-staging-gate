import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { Flagsmith } from "../src/flagsmith.mjs";

const env = process.env;
const flagName = "compact_layout";
const flagsmith = new Flagsmith({
  url: env.FLAGSMITH_URL, key: env.FLAGSMITH_ENVIRONMENT_KEY, token: env.FLAGSMITH_MANAGEMENT_KEY,
  tag: env.FLAG_TAG || "toggle-gate",
});
const gate = new URL(env.GATE_URL || "http://127.0.0.1:3100");

function isLoopback(url) {
  return ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
}

async function request(path, method = "GET") {
  const response = await fetch(new URL(path, gate), {
    method, signal: AbortSignal.timeout(15_000),
    headers: method === "POST" ? { authorization: `Bearer ${env.GATE_TOKEN}` } : {},
  });
  assert.ok(response.ok, `${path} returned HTTP ${response.status}`);
  return response.json();
}

async function waitFor(label, check) {
  const end = Date.now() + 120_000;
  do {
    const result = await check();
    if (result) return result;
    await delay(1_000);
  } while (Date.now() < end);
  throw new Error(`Timed out waiting for ${label}`);
}

async function waitForJob(id) {
  return waitFor(`job ${id}`, async () => {
    const job = await request(`/jobs/${id}`);
    if (job.status !== "done") return;
    assert.ok(!job.error, job.error);
    return job;
  });
}

async function main() {
  assert.ok(isLoopback(flagsmith.api) && isLoopback(gate), "The smoke check requires a local Flagsmith instance and gate");
  const environment = await flagsmith.environment();
  assert.ok(environment.name.toLowerCase() === "staging" && !environment.use_v2_feature_versioning,
    "Use the sample Staging environment with direct flag updates enabled");
  const original = await flagsmith.snapshot();
  const flag = original.flags.find(item => item.name === flagName);
  const seeded = [flagName, ...Array.from({ length: 9 }, (_, index) => `gate_fixture_${index + 1}`)];
  assert.deepEqual(Object.keys(original.values).sort(), seeded.sort(), "Seed the ten sample flags before running the smoke check");

  const statesPath = `${flagsmith.environmentPath}featurestates/`;
  const states = await flagsmith.list(statesPath);
  const state = states.find(item => item.feature === flag.id && item.identity == null && item.feature_segment == null);
  assert.equal(state?.enabled, flag.enabled, "Could not identify the original staging default");
  const hooks = await flagsmith.list(`${flagsmith.environmentPath}webhooks/`);
  const expectedWebhook = env.FLAGSMITH_WEBHOOK_URL || "http://toggle-runner.test:3100/webhooks/flagsmith";
  assert.ok(env.WEBHOOK_SECRET && hooks.some(hook => hook.url === expectedWebhook && hook.enabled && hook.secret === env.WEBHOOK_SECRET),
    "Register the sample webhook with npm run seed -- --webhook");

  const originalJobs = await request("/jobs");
  assert.ok(originalJobs.every(job => job.status === "done"), "Wait for active jobs to finish before changing the staging flag");
  const baseline = await waitForJob((await request("/baseline", "POST")).id);
  assert.deepEqual(baseline.baseline?.flags, original.values, "Staging changed while recording the baseline");
  const setFlag = async enabled => {
    const updated = await flagsmith.request(`${statesPath}${state.id}/`, { method: "PUT", body: { enabled } });
    assert.equal(updated.enabled, enabled, "Flagsmith did not apply the staging change");
  };

  let touched = false;
  try {
    let sequence = baseline.sequence;
    for (const enabled of [!flag.enabled, flag.enabled]) {
      touched = true;
      await setFlag(enabled);
      const job = await waitFor(`the ${flagName} webhook`, async () => {
        const jobs = await request("/jobs");
        return jobs.find(item => item.sequence > sequence && item.event?.environmentId === environment.id &&
          item.event.flag === flagName && item.event.after === enabled);
      });
      sequence = job.sequence;
      const reportUrl = `/runs/${job.id}`;
      console.log(`Webhook received: ${new URL(reportUrl, gate)}`);
      await waitForJob(job.id);
      const report = await request(`${reportUrl}/report.json`);
      assert.equal(report.trigger, "webhook");
      assert.equal(report.verdict, "pass", report.reason);
      assert.deepEqual(report.change, { flag: flagName, before: !enabled, after: enabled });
      assert.equal(report.cases.filter(item => item.kind === "baseline").length, 2);
      assert.equal(report.cases.filter(item => item.kind === "pairwise").length, 6);
      assert.ok(report.cases.every(item => item.status === "passed" && item.verified));
      assert.equal(report.coverage.covered, 180);
      assert.equal(report.coverage.total, 180);
      const query = new URLSearchParams({ deployment: report.deployment, snapshot: report.snapshot.fingerprint });
      const promotion = await request(`/promotion?${query}`);
      assert.equal(promotion.verdict, "pass", promotion.reason);
      console.log(`Passed: 8 Playwright cases and ${report.coverage.covered}/${report.coverage.total} pair settings.`);
    }
  } finally {
    if (touched) {
      const current = await flagsmith.snapshot();
      if (current.values[flagName] !== flag.enabled) await setFlag(flag.enabled);
      assert.deepEqual((await flagsmith.snapshot()).values, original.values, "Staging defaults changed during the check");
      console.log("Original staging flag settings verified.");
    }
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
