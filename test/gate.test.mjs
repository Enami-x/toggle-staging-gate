import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { browserCases } from "../src/browser.mjs";
import { digest, Flagsmith } from "../src/flagsmith.mjs";
import { coverage, pairwise } from "../src/matrix.mjs";
import { Runner } from "../src/runner.mjs";
import { createHandler } from "../src/server.mjs";
import { Store } from "../src/store.mjs";
import { JourneyFailure } from "../src/verdict.mjs";
import { flagEvent } from "../src/webhook.mjs";

const names = ["alpha", "beta", ...Array.from({ length: 8 }, (_, i) => `flag_${i}`)];
const controls = ["alpha", "beta"];
const token = "test-gate-token";
const secret = "test-signing-secret";

function tempStore(t) {
  const directory = mkdtempSync(join(tmpdir(), "toggle-gate-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return new Store(directory);
}

function signedBody(enabled, options = {}) {
  const { timestamp = "2026-11-28T06:30:00.000Z", identity = null, previous = !enabled, featureId = 1, flag = "alpha" } = options;
  const body = JSON.stringify({
    event_type: "FLAG_UPDATED",
    data: {
      timestamp, changed_by: "hidden@example.test", previous_state: previous == null ? null : { enabled: previous },
      new_state: {
        enabled, environment: { id: 17, name: "Staging" }, identity, identity_identifier: null,
        feature_segment: null, feature_state_value: null, feature: { id: featureId, name: flag, type: "STANDARD" },
      },
    },
  });
  return { body, headers: { "x-flagsmith-signature": createHmac("sha256", secret).update(body).digest("hex") } };
}

async function inject(handler, method, url, { headers = {}, body = "" } = {}) {
  const req = Readable.from(body ? [Buffer.from(body)] : []);
  Object.assign(req, { method, url, headers });
  const res = {
    writeHead(status, headers) { Object.assign(this, { status, headers, headersSent: true }); },
    end(body) { this.body = body; },
  };
  await handler(req, res);
  return {
    status: res.status,
    body: res.headers["content-type"].startsWith("application/json") ? JSON.parse(res.body) : res.body,
  };
}

function harness(t, { flagNames = names, journey = () => "passed" } = {}) {
  const store = tempStore(t);
  let values = Object.fromEntries(flagNames.map(name => [name, false]));
  let deployment = "build-1";
  let revision = 0;
  const flagsmith = {
    async snapshot() {
      const flags = flagNames.map((name, index) => ({ id: index + 1, name, enabled: values[name] }));
      return { environmentId: 17, flags, values: { ...values }, catalog: digest(flagNames),
        surroundings: "other-defaults", fingerprint: digest([values, revision]) };
    },
  };
  const runner = new Runner({
    store, flagsmith, getDeployment: async () => deployment,
    runCase: async item => {
      const status = await journey(item);
      return { ...item, verified: status !== "inconclusive", status, error: status === "failed" ? "assertion failed" : undefined };
    },
  });
  const handler = createHandler({ runner, store, flagsmith, activeIdentities: new Set(), gateToken: token, webhookSecret: secret });
  const auth = { headers: { authorization: `Bearer ${token}` } };
  return {
    store, runner, handler,
    flip(name, enabled) { values = { ...values, [name]: enabled }; revision++; },
    deploy(id) { deployment = id; },
    async post(path, options = auth) {
      const result = await inject(handler, "POST", path, options);
      await runner.worker;
      return result;
    },
    get(path) { return inject(handler, "GET", path); },
  };
}

test("the generated matrix covers every Boolean pair for one to ten flags", () => {
  for (let count = 1; count <= 10; count++) {
    const sample = names.slice(0, count);
    const rows = pairwise(sample);
    assert.ok(rows.length <= 6);
    assert.deepEqual(coverage(sample, rows), { flags: count, covered: 2 * count * (count - 1), total: 2 * count * (count - 1) });
    for (const name of sample) assert.equal(new Set(rows.map(row => row[name])).size, 2);
  }
  assert.equal(pairwise(names).length, 6);
  assert.throws(() => pairwise([...names, "flag_11"]));
});

test("an eleven-flag catalog holds promotion with an explicit limit and no coverage", async t => {
  const h = harness(t);
  await h.post("/baseline");
  const previous = h.store.state.observed;
  const flags = [...previous.flags, { id: 11, name: "flag_11", enabled: false }];
  h.runner.flagsmith.snapshot = async () => ({
    ...previous, flags, values: { ...previous.values, flag_11: false },
    catalog: digest(flags.map(flag => flag.name)), fingerprint: digest(flags),
  });

  const message = "Expected 1–10 tagged Boolean flags, found 11";
  const { body: baseline } = await h.post("/baseline");
  assert.equal((await h.get(`/jobs/${baseline.id}`)).body.error, message);
  for (const { body: run } of [
    await h.post("/run"),
    await h.post("/webhooks/flagsmith", signedBody(false)),
  ]) {
    const report = h.store.report(run.id);
    assert.equal(report.verdict, "inconclusive");
    assert.equal(report.reason, message);
    assert.equal(report.snapshot.flags.length, 11);
    assert.deepEqual(report.planned, []);
    assert.deepEqual(report.cases, []);
    assert.equal(Object.hasOwn(report, "coverage"), false);
  }
  assert.deepEqual(h.store.state.observed, previous);
  assert.equal((await h.get("/promotion")).status, 409);
});

test("two signed saves enter the same runner, with duplicates and identity events ignored", async t => {
  const h = harness(t);
  assert.equal((await h.post("/baseline")).status, 202);
  const invalid = signedBody(true);
  invalid.headers["x-flagsmith-signature"] = "invalid";
  assert.equal((await h.post("/webhooks/flagsmith", invalid)).status, 401);
  assert.equal((await h.post("/webhooks/flagsmith", signedBody(true, { identity: 9 }))).status, 200);
  const unknown = await h.post("/webhooks/flagsmith", signedBody(true, { featureId: 99, flag: "untagged" }));
  assert.ok(h.store.state.jobs.find(job => job.id === unknown.body.id).ignored);

  h.flip("alpha", true);
  const on = signedBody(true, { previous: null });
  const first = await h.post("/webhooks/flagsmith", on);
  const duplicate = await h.post("/webhooks/flagsmith", on);
  assert.equal(duplicate.body.duplicate, true);
  assert.equal(duplicate.body.id, first.body.id);

  h.flip("alpha", false);
  const second = await h.post("/webhooks/flagsmith", signedBody(false, { timestamp: "2026-11-28T06:30:01.000Z" }));
  assert.notEqual(first.body.id, second.body.id);
  for (const id of [first.body.id, second.body.id]) {
    const report = h.store.report(id);
    assert.equal(report.verdict, "pass");
    assert.equal(report.cases.length, 8);
    assert.equal(report.coverage.covered, 180);
    assert.equal(Object.hasOwn(report.event, "changed_by"), false);
    assert.equal((await h.get(`/runs/${id}`)).status, 200);
  }
  assert.deepEqual(h.store.report(first.body.id).change, { flag: "alpha", before: false, after: true });
  assert.deepEqual(h.store.report(second.body.id).change, { flag: "alpha", before: true, after: false });
  assert.equal((await h.get("/promotion")).status, 200);
});

test("run history links to active jobs before their case results are written", async t => {
  const h = harness(t);
  const { job } = h.store.enqueue({ kind: "manual" });
  const index = await h.get("/");
  assert.match(index.body, new RegExp(`href="/runs/${job.id}"`));
  assert.match(index.body, /http-equiv="refresh"/);
  assert.equal((await h.get("/jobs")).body[0].id, job.id);

  const url = `/runs/${job.id}`;
  const queued = await h.get(url);
  assert.equal(queued.status, 200);
  assert.match(queued.body, /QUEUED/);
  job.status = "running";
  h.store.writeReport({ id: job.id, cases: [{ id: "previous", flags: {} }], planned: ["previous", "candidate"] });
  const running = await h.get(url);
  assert.match(running.body, /RUNNING/);
  assert.match(running.body, /1 \/ 2 planned cases complete/);
});

test("manual trigger attributes a pairwise failure, records all four states, and can replay", async t => {
  const h = harness(t, { journey: ({ flags }) => flags.alpha && flags.beta ? "failed" : "passed" });
  await h.post("/baseline");
  h.flip("alpha", true);
  const { body } = await h.post("/run");
  const report = h.store.report(body.id);
  assert.equal(report.verdict, "regression");
  assert.equal(report.cases.filter(row => row.kind === "pairwise").length, 6);
  assert.equal(report.coverage.covered, 180);
  assert.deepEqual(report.pair.flags, controls);
  assert.equal(report.cases.find(item => item.id === report.pair.both).status, "failed");
  for (const id of [report.pair.neither, report.pair.flagOnly, report.pair.companionOnly]) {
    assert.equal(report.cases.find(item => item.id === id).status, "passed");
  }
  assert.equal((await h.get("/promotion")).status, 409);

  const replay = await h.post(`/runs/${body.id}/replay/${report.regression.caseId}`);
  assert.equal(h.store.report(replay.body.id).cases[0].status, "failed");
  assert.equal((await h.get("/promotion")).body.runId, body.id);
});

test("replays show reproduction and verification separately from the suite verdict", async t => {
  let replayStatus = "failed";
  const h = harness(t, {
    flagNames: controls,
    journey: item => item.kind === "replay" ? replayStatus : item.flags.alpha && item.flags.beta ? "failed" : "passed",
  });
  await h.post("/baseline");
  h.flip("alpha", true);
  const { body: original } = await h.post("/run");
  const report = h.store.report(original.id);
  const flags = { alpha: true, beta: true };
  for (const [status, label, verified] of [
    ["failed", "Reproduced", true],
    ["passed", "Not reproduced", true],
    ["inconclusive", "Not reproduced", false],
  ]) {
    replayStatus = status;
    const { body: replay } = await h.post(`/runs/${original.id}/replay/${report.regression.caseId}`);
    const { body: data } = await h.get(`/runs/${replay.id}/report.json`);
    assert.deepEqual(data.replayResult, { label, flags, verified });
    assert.equal(data.verdict, "inconclusive");
    const { body: page } = await h.get(`/runs/${replay.id}`);
    assert.ok(page.includes(`<strong>${label}</strong>`));
    assert.ok(page.includes(verified ? "Flags verified" : "Flags unverified"));
    assert.ok(page.includes("alpha=on, beta=on"));
  }
  const { body: promotion } = await h.get("/promotion");
  assert.equal(promotion.runId, original.id);
  assert.equal(promotion.verdict, "regression");
});

test("unverified coverage and pre-existing failures fail closed", async t => {
  for (const result of ["inconclusive", "failed"]) {
    const h = harness(t, { flagNames: controls, journey: item => item.id === "previous" ? result : "passed" });
    await h.post("/baseline");
    h.flip("alpha", true);
    const run = await h.post("/run");
    assert.equal(h.store.report(run.body.id).verdict, "inconclusive");
    assert.equal((await h.get("/promotion")).status, 409);
  }
  const h = harness(t, { flagNames: controls, journey: item => item.id === "pairwise-1" ? "inconclusive" : "passed" });
  await h.post("/baseline");
  h.flip("alpha", true);
  const run = await h.post("/run");
  assert.equal(h.store.report(run.body.id).coverage.covered, 3);
  assert.equal(h.store.report(run.body.id).verdict, "inconclusive");
});

test("a new deployment permanently supersedes a pass and a manual rerun can test it", async t => {
  const h = harness(t, { flagNames: controls });
  await h.post("/baseline");
  h.flip("alpha", true);
  const first = await h.post("/run");
  assert.equal((await h.get("/promotion")).status, 200);
  h.deploy("build-2");
  assert.equal((await h.get("/promotion")).body.verdict, "inconclusive");
  h.deploy("build-1");
  assert.equal((await h.get("/promotion")).status, 409);
  h.deploy("build-2");
  const second = await h.post("/run");
  assert.equal(h.store.report(first.body.id).invalidated.fresh, false);
  assert.equal(h.store.report(second.body.id).deployment, "build-2");
  assert.equal((await h.get("/promotion")).status, 200);
});

test("a newer tagged delivery during a run stops the old result from passing", async t => {
  let gate;
  let started;
  const startedCase = new Promise(resolve => { started = resolve; });
  const release = new Promise(resolve => { gate = resolve; });
  const h = harness(t, { flagNames: controls, journey: async item => {
    if (item.id === "previous") {
      started();
      await release;
    }
    return "passed";
  } });
  await h.post("/baseline");
  h.flip("alpha", true);
  const first = await inject(h.handler, "POST", "/webhooks/flagsmith", signedBody(true));
  await startedCase;
  h.flip("alpha", false);
  const second = await inject(h.handler, "POST", "/webhooks/flagsmith",
    signedBody(false, { timestamp: "2026-11-28T06:30:01.000Z" }));
  gate();
  await h.runner.worker;
  assert.equal(h.store.report(first.body.id).verdict, "inconclusive");
  assert.match(h.store.report(first.body.id).reason, /newer/);
  assert.equal(h.store.report(second.body.id).verdict, "pass");
});

test("Flagsmith discovery paginates, loads tag IDs, and uses separate SDK authentication", async () => {
  const calls = [];
  const mock = new Flagsmith({
    url: "http://flagsmith.test", key: "environment-key", token: "management-token", tag: "toggle-gate",
    fetcher: async (url, options) => {
      calls.push({ path: url.pathname, query: url.search, ...options });
      const feature = (id, name, extra = {}) => ({ id, name, type: "STANDARD", tags: [10], ...extra });
      const state = (id, extra = {}) => ({ id, feature: id, enabled: false, identity: null, feature_segment: null, ...extra });
      let response;
      switch (url.pathname) {
        case "/api/v1/environments/environment-key/": response = { id: 17, project: 5 }; break;
        case "/api/v1/projects/5/": response = { use_edge_identities: false }; break;
        case "/api/v1/projects/5/tags/": response = [{ id: 10, label: "toggle-gate" }]; break;
        case "/api/v1/projects/5/features/":
          response = url.searchParams.has("page")
            ? { results: [feature(2, "remote_value"), feature(3, "untagged", { tags: [] }), feature(4, "multivariate", { type: "MULTIVARIATE" })], next: null }
            : { results: [feature(1, "alpha")], next: "?page=2" };
          break;
        case "/api/v1/environments/environment-key/featurestates/":
          response = [state(1), state(2, { feature_state_value: "hello" }), state(3), state(4), state(1, { identity: 7, enabled: true })];
          break;
        case "/api/v1/environments/environment-key/identities/":
          response = { id: 7, identifier: JSON.parse(options.body).identifier };
          break;
        case "/api/v1/environments/environment-key/identities/7/featurestates/": response = {}; break;
        case "/api/v1/environments/environment-key/identities/7/": return new Response(null, { status: 204 });
        case "/api/v1/identities/": response = { flags: [{ feature: { name: "alpha" }, enabled: true }] }; break;
        default: throw new Error(`Unexpected path ${url.pathname}`);
      }
      return Response.json(response);
    },
  });
  const snapshot = await mock.snapshot();
  assert.deepEqual(snapshot.flags, [{ id: 1, name: "alpha", enabled: false }]);
  const identity = "toggle-gate-test";
  const id = await mock.createIdentity(identity);
  await mock.setOverride(id, 1, true);
  assert.deepEqual(await mock.servedFlags(identity), { alpha: true });
  await mock.deleteIdentity(id, identity);
  assert.equal(calls.find(call => call.method === "POST" && call.path.endsWith("/featurestates/")).body, '{"feature":1,"enabled":true}');
  const sdk = calls.find(call => call.path === "/api/v1/identities/");
  assert.equal(sdk.query, "?identifier=toggle-gate-test");
  assert.equal(sdk.headers["X-Environment-Key"], "environment-key");
  assert.equal(sdk.headers.authorization, undefined);
  assert.equal(calls[0].headers.authorization, "Api-Key management-token");
});

test("Flagsmith preserves validation details without changing the default error message", async () => {
  const validation = { url: ["Enter a valid URL."] };
  const flagsmith = new Flagsmith({
    url: "http://flagsmith.test", key: "environment-key", token: "management-token",
    fetcher: async () => Response.json(validation, { status: 400 }),
  });

  await assert.rejects(flagsmith.request("environments/environment-key/webhooks/", { method: "POST" }), error => {
    assert.equal(error.status, 400);
    assert.equal(error.message, "Flagsmith POST request failed (HTTP 400)");
    assert.deepEqual(error.validation, validation);
    assert.equal(Object.keys(error).includes("validation"), false);
    return true;
  });
});

const socketFailure = message => new TypeError("fetch failed", {
  cause: Object.assign(new Error(message), { code: "UND_ERR_SOCKET" }),
});

test("transient failures retry only idempotent discovery reads", async () => {
  const requests = new Map();
  const flagsmith = new Flagsmith({
    url: "http://flagsmith.test", key: "environment-key", token: "management-token",
    fetcher: async (url, { method }) => {
      const endpoint = `${method} ${url.pathname}`;
      const count = (requests.get(endpoint) ?? 0) + 1;
      requests.set(endpoint, count);
      if (url.pathname.endsWith("/environment-key/") && count === 2) return Response.json({ id: 1, project: 5 });
      if (url.pathname.endsWith("/5/")) return Response.json({});
      if (url.pathname.endsWith("/tags/") || url.pathname.endsWith("/features/")) return Response.json([]);
      if (method === "GET" && url.pathname.endsWith("/featurestates/") && count === 3) return Response.json([]);
      if (url.pathname.endsWith("/webhooks/")) return Response.json({}, { status: 401 });
      throw socketFailure("other side closed");
    },
  });
  const snapshot = await flagsmith.snapshot();
  assert.deepEqual(snapshot.values, {});
  assert.equal(requests.get("GET /api/v1/environments/environment-key/"), 2);
  assert.equal(requests.get("GET /api/v1/environments/environment-key/featurestates/"), 3);
  await assert.rejects(flagsmith.createIdentity("temporary-id"), /fetch failed/);
  await assert.rejects(flagsmith.setOverride(1, 2, true), /fetch failed/);
  await assert.rejects(flagsmith.servedFlags("temporary-id"), /fetch failed/);
  await assert.rejects(flagsmith.list(flagsmith.environmentPath + "webhooks/"), /HTTP 401/);
  assert.equal(requests.get("POST /api/v1/environments/environment-key/identities/"), 1);
  assert.equal(requests.get("POST /api/v1/environments/environment-key/identities/1/featurestates/"), 1);
  assert.equal(requests.get("GET /api/v1/identities/"), 1);
  assert.equal(requests.get("GET /api/v1/environments/environment-key/webhooks/"), 1);
});

test("exhausted discovery retries hold promotion and report a redacted cause", async t => {
  const h = harness(t);
  let attempts = 0;
  h.runner.flagsmith = new Flagsmith({
    url: "http://flagsmith.test", key: "example-env-key", token: "example-admin-token",
    fetcher: async () => {
      attempts++;
      throw socketFailure("other side closed at http://flagsmith.test/example-env-key/ with example-admin-token");
    },
  });
  const { body: job } = await h.post("/run");
  const { body: report } = await h.get(`/runs/${job.id}/report.json`);
  assert.equal(attempts, 3);
  assert.equal(report.verdict, "inconclusive");
  assert.deepEqual(report.cases, []);
  assert.match(report.reason, /attempt 3.*UND_ERR_SOCKET: other side closed/);
  assert.doesNotMatch(report.reason, /example-env-key|example-admin-token/);
  assert.equal((await h.get("/promotion")).status, 409);
});

test("browser cases isolate identities, verify flags, save evidence, and clean up", async t => {
  const store = tempStore(t);
  const activeIdentities = new Set();
  const identities = new Map();
  const seen = [];
  const flagsmith = {
    async createIdentity(identifier) { identities.set(identifier, {}); return identifier; },
    async setOverride(id, feature, enabled) { identities.get(id)[feature === 1 ? "alpha" : "beta"] = enabled; },
    async deleteIdentity(id) { identities.delete(id); },
  };
  const fixture = {
    deploymentId: async () => "build-1",
    prepare: async ({ identifier }) => { assert.ok(activeIdentities.has(identifier)); },
    readFlags: async ({ identifier }) => seen.length === 2 ? {} : identities.get(identifier),
    run: async ({ identifier }) => {
      seen.push(identifier);
      if (seen.length === 2) throw new JourneyFailure("Expected test assertion");
    },
  };
  let contexts = 0;
  let closed = 0;
  const launchBrowser = async () => ({
    isConnected: () => true,
    async newContext() {
      contexts++;
      return {
        setDefaultTimeout() {}, setDefaultNavigationTimeout() {},
        tracing: { async start() {}, async stop({ path }) { writeFileSync(path, "fake trace"); } },
        async newPage() { return { async screenshot({ path }) { writeFileSync(path, "fake screenshot"); } }; },
        async close() { closed++; },
      };
    },
  });
  const run = browserCases({ flagsmith, fixture, activeIdentities, store, launchBrowser });
  const catalog = [{ id: 1, name: "alpha" }, { id: 2, name: "beta" }];
  const results = [];
  for (let i = 1; i <= 3; i++) {
    results.push(await run({ id: `case-${i}`, flags: { alpha: i > 1, beta: false } }, catalog, store.dataDir, "build-1"));
  }
  assert.deepEqual(results.map(result => result.status), ["passed", "failed", "inconclusive"]);
  assert.equal(results[1].screenshot, "case-2/failure.png");
  assert.equal(results[1].trace, "case-2/trace.zip");
  assert.equal(new Set(seen).size, 2);
  assert.equal(contexts, 3);
  assert.equal(closed, 3);
  assert.equal(identities.size, 0);
  assert.equal(activeIdentities.size, 0);
  assert.deepEqual(store.state.identities, []);
});

test("the parser ignores no-op saves and other webhook event types", () => {
  assert.equal(flagEvent(JSON.parse(signedBody(true, { previous: true }).body)), null);
  assert.equal(flagEvent({ event_type: "NEW_VERSION_PUBLISHED" }), null);
});
