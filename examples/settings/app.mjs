import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { Flagsmith } from "../../src/flagsmith.mjs";

const { FLAGSMITH_URL, FLAGSMITH_ENVIRONMENT_KEY, SETTINGS_PORT = "3200" } = process.env;
if (!FLAGSMITH_URL || !FLAGSMITH_ENVIRONMENT_KEY) throw new Error("Set the Flagsmith URL and environment key");

const flagsmith = new Flagsmith({ url: FLAGSMITH_URL, key: FLAGSMITH_ENVIRONMENT_KEY });
const page = await readFile(new URL("./page.html", import.meta.url));
const source = await readFile(new URL(import.meta.url));
const deployment = `settings-${createHash("sha256").update(page).update(source).digest("hex").slice(0, 12)}`;
const identityPattern = /^toggle-gate-[a-f0-9-]{36}$/;

function reply(res, status, body, type = "application/json") {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(type === "application/json" ? JSON.stringify(body) : body);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://settings.internal");
  if (req.method !== "GET") return reply(res, 405, { error: "Method not allowed" });
  if (url.pathname === "/") return reply(res, 200, page, "text/html; charset=utf-8");
  if (url.pathname === "/build") return reply(res, 200, { deployment });
  if (url.pathname !== "/flags") return reply(res, 404, { error: "Page not found" });

  const identifier = url.searchParams.get("identity");
  if (!identifier || !identityPattern.test(identifier)) return reply(res, 400, { error: "Expected a gate identity" });
  try {
    return reply(res, 200, await flagsmith.servedFlags(identifier));
  } catch {
    return reply(res, 502, { error: "Staging flag evaluation failed" });
  }
});

server.listen(Number(SETTINGS_PORT), "127.0.0.1", () => {
  console.info(`Settings fixture listening on http://127.0.0.1:${SETTINGS_PORT}`);
});
