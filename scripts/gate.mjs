const [command, runId, caseId] = process.argv.slice(2);
const paths = {
  baseline: "/baseline",
  run: "/run",
  status: "/promotion",
  job: runId && `/jobs/${encodeURIComponent(runId)}`,
  replay: runId && caseId && `/runs/${encodeURIComponent(runId)}/replay/${encodeURIComponent(caseId)}`,
};
if (!Object.hasOwn(paths, command) || !paths[command]) {
  console.error("Usage: npm run gate -- baseline | run | status | job JOB_ID | replay RUN_ID CASE_ID");
  process.exit(2);
}

const url = new URL(paths[command], process.env.GATE_URL || "http://127.0.0.1:3100");
const headers = { authorization: `Bearer ${process.env.GATE_TOKEN || ""}` };
try {
  const response = await fetch(url, {
    method: ["status", "job"].includes(command) ? "GET" : "POST",
    headers, signal: AbortSignal.timeout(20_000),
  });
  const data = await response.json();
  console.log(JSON.stringify(data, null, 2));
  if (!response.ok) process.exitCode = 1;
  if (response.status === 202) console.log(`Job details: ${new URL(`/jobs/${data.id}`, url)}`);
} catch (error) {
  console.error(error.cause?.message || error.message);
  process.exitCode = 1;
}
