import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { browserCases } from "./browser.mjs";
import { digest, Flagsmith } from "./flagsmith.mjs";
import { indexPage, replayResult, reportPage } from "./report.mjs";
import { Runner } from "./runner.mjs";
import * as sample from "./sample.mjs";
import { Store } from "./store.mjs";
import { equalsSecret, flagEvent, validSignature } from "./webhook.mjs";

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function reply(res, status, body, type = "application/json") {
  res.writeHead(status, { "cache-control": "no-store", "content-type": `${type}; charset=utf-8`, "x-content-type-options": "nosniff" });
  res.end(type === "application/json" ? JSON.stringify(body) : body);
}

async function requestBody(req) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > 64 * 1024) {
      req.resume();
      throw new HttpError(413, "Request body is too large");
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function parseJson(raw) {
  try {
    const body = JSON.parse(raw.toString("utf8"));
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
    return body;
  } catch {
    throw new HttpError(400, "Expected a JSON object");
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CASE_ID = /^[a-z0-9-]{1,80}$/;

export function createHandler({ runner, store, flagsmith, activeIdentities, gateToken, webhookSecret, sampleEnabled, sampleBuild, sampleHtml = sample.samplePage() }) {
  function enqueue(res, task) {
    const { job, duplicate } = store.enqueue(task);
    if (!duplicate) {
      if (task.event) {
        const { environmentId, flag, before, after, timestamp } = task.event;
        console.info("Webhook", JSON.stringify({ jobId: job.id, environmentId, flag, before, after, timestamp }));
      }
      runner.start();
    }
    reply(res, 202, { id: job.id, duplicate, status: job.status });
  }

  return async (req, res) => {
    try {
      const url = new URL(req.url, "http://runner.internal");
      const [, route, id, action, caseId, file, extra] = url.pathname.split("/");
      if (req.method === "POST" && url.pathname === "/webhooks/flagsmith") {
        const raw = await requestBody(req);
        if (!validSignature(raw, req.headers["x-flagsmith-signature"], webhookSecret)) {
          throw new HttpError(401, "Invalid Flagsmith signature");
        }
        const event = flagEvent(parseJson(raw));
        return event ? enqueue(res, { kind: "webhook", event }) : reply(res, 200, { ignored: true });
      }

      if (req.method === "POST") {
        if (!equalsSecret(req.headers.authorization, `Bearer ${gateToken}`)) throw new HttpError(401, "Invalid gate token");
        if (url.pathname === "/baseline") return enqueue(res, { kind: "baseline" });
        if (url.pathname === "/run") return enqueue(res, { kind: "manual" });
        if (route === "runs" && UUID.test(id) && action === "replay" && CASE_ID.test(caseId) && file === undefined) {
          const source = store.report(id);
          if (!source?.finishedAt || !source.cases.some(item => item.id === caseId)) throw new HttpError(404, "Saved case was not found");
          return enqueue(res, { kind: "replay", runId: id, caseId });
        }
      }

      if (req.method === "GET") {
        if (url.pathname === "/health") return reply(res, 200, { status: "ok" });
        if (url.pathname === "/promotion") {
          const promotion = await runner.promotion();
          const expectedDeployment = url.searchParams.get("deployment");
          const expectedSnapshot = url.searchParams.get("snapshot");
          if (!promotion.hold && ((expectedDeployment && expectedDeployment !== promotion.deployment) ||
            (expectedSnapshot && expectedSnapshot !== promotion.snapshot))) {
            return reply(res, 409, { ...promotion, verdict: "inconclusive", hold: true, reason: "The requested deployment or snapshot did not pass" });
          }
          return reply(res, promotion.hold ? 409 : 200, promotion);
        }
        if (url.pathname === "/") return reply(res, 200, indexPage(store.state.jobs, await runner.promotion()), "text/html");
        if (url.pathname === "/jobs") return reply(res, 200, store.state.jobs);
        if (route === "jobs" && UUID.test(id) && action === undefined) {
          const job = store.state.jobs.find(item => item.id === id);
          if (job) return reply(res, 200, job);
        }
        if (route === "runs" && UUID.test(id)) {
          const report = store.report(id);
          if (action === undefined && !report?.finishedAt) {
            const job = store.state.jobs.find(item => item.id === id && item.kind !== "baseline" && !item.ignored);
            if (job) {
              return reply(res, 200, reportPage(report ?? { id, cases: [], planned: [] }, null, job), "text/html");
            }
          }
          if (!report) throw new HttpError(404, "Run report was not found");
          if (report.replayOf && (action === undefined || action === "report.json")) {
            const { runId, caseId: originalId } = report.replayOf;
            const original = store.report(runId)?.cases.find(item => item.id === originalId);
            report.replayResult = replayResult(report, original);
          }
          if (action === undefined) return reply(res, 200, reportPage(report, await runner.promotion()), "text/html");
          if (action === "report.json" && caseId === undefined) return reply(res, 200, report);
          if (action === "artifacts" && CASE_ID.test(caseId) && ["failure.png", "trace.zip"].includes(file) && extra === undefined) {
            const row = report.cases.find(item => item.id === caseId);
            if (![row?.screenshot, row?.trace].includes(`${caseId}/${file}`)) throw new HttpError(404, "Artifact was not recorded");
            const path = join(store.runDir(id), caseId, file);
            const metadata = await stat(path);
            res.writeHead(200, {
              "content-type": file === "trace.zip" ? "application/zip" : "image/png",
              "content-length": metadata.size, "cache-control": "no-store",
              "x-content-type-options": "nosniff",
            });
            const stream = createReadStream(path);
            stream.on("error", () => res.destroy());
            res.on("close", () => stream.destroy());
            return stream.pipe(res);
          }
        }
        if (sampleEnabled) {
          if (url.pathname === "/sample") return reply(res, 200, sampleHtml, "text/html");
          if (url.pathname === "/sample/build") return reply(res, 200, { deployment: sampleBuild });
          if (url.pathname === "/sample/flags") {
            const identity = url.searchParams.get("identity");
            if (!activeIdentities.has(identity)) throw new HttpError(404, "Sample identity was not found");
            return reply(res, 200, await flagsmith.servedFlags(identity));
          }
        }
      }
      throw new HttpError(404, "Route was not found");
    } catch (error) {
      if (res.headersSent) return res.destroy();
      const status = error instanceof HttpError ? error.status : 500;
      if (status === 500) console.error("Request failed", error.message);
      return reply(res, status, { error: status === 500 ? "Request failed" : error.message });
    }
  };
}

async function main() {
  const env = process.env;
  for (const name of ["FLAGSMITH_URL", "FLAGSMITH_ENVIRONMENT_KEY", "FLAGSMITH_MANAGEMENT_KEY", "WEBHOOK_SECRET", "GATE_TOKEN"]) {
    if (!env[name]) throw new Error(`Set ${name} in .env`);
  }
  if (Boolean(env.APP_URL) !== Boolean(env.JOURNEY_MODULE)) throw new Error("Set APP_URL and JOURNEY_MODULE together");
  const port = Number(env.PORT || 3100);
  const host = env.HOST || "127.0.0.1";
  const appUrl = env.APP_URL || `http://127.0.0.1:${port}`;
  const fixture = env.JOURNEY_MODULE ? await import(pathToFileURL(resolve(env.JOURNEY_MODULE))) : sample;
  for (const name of ["deploymentId", "prepare", "readFlags", "run"]) {
    if (typeof fixture[name] !== "function") throw new Error(`The journey module must export ${name}()`);
  }
  const getDeployment = async () => {
    const id = await fixture.deploymentId({ appUrl });
    if (typeof id !== "string" || !id.trim()) throw new Error("The app did not return a deployment ID");
    return id;
  };
  const flagsmith = new Flagsmith({
    url: env.FLAGSMITH_URL, key: env.FLAGSMITH_ENVIRONMENT_KEY, token: env.FLAGSMITH_MANAGEMENT_KEY, tag: env.FLAG_TAG || "toggle-gate",
  });
  const store = new Store(resolve(env.DATA_DIR || ".toggle"));
  const activeIdentities = new Set();
  const runCase = browserCases({ flagsmith, fixture, appUrl, activeIdentities, store });
  const runner = new Runner({ flagsmith, store, getDeployment, runCase });
  const sampleVariant = env.SAMPLE_DEPLOYMENT || "fixed";
  if (fixture === sample && !["buggy", "fixed"].includes(sampleVariant)) {
    throw new Error("SAMPLE_DEPLOYMENT must be buggy or fixed");
  }
  const sampleHtml = sample.samplePage(fixture === sample ? sampleVariant : "fixed");
  const sampleBuild = `sample-signup-${sampleVariant}-${digest([sampleHtml, sample.prepare.toString(), sample.run.toString()]).slice(0, 12)}`;
  const server = createServer(createHandler({
    runner, store, flagsmith, activeIdentities, sampleBuild, sampleHtml, sampleEnabled: fixture === sample,
    gateToken: env.GATE_TOKEN, webhookSecret: env.WEBHOOK_SECRET,
  }));
  server.on("error", error => {
    console.error(`Could not start the gate: ${error.message}`);
    process.exitCode = 1;
  });
  server.listen(port, host, () => {
    console.info(`Toggle gate listening on http://${host}:${port}`);
    runner.start();
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
