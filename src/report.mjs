const escape = value => String(value ?? "").replace(/[&<>"']/g, char =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char],
);

const styles = `
  * { box-sizing: border-box; }
  body { margin: 0; background: #f5f6f2; color: #192622; font: 16px/1.5 system-ui, sans-serif; }
  main { width: min(72rem, 100%); margin: auto; padding: 2.5rem 1rem; }
  h1, h2 { line-height: 1.2; letter-spacing: -.03em; }
  a { color: #165c42; }
  header, section { background: white; border: 1px solid #d9e2d8; border-radius: .75rem; padding: 1.25rem; margin-block: 1rem; }
  .table { overflow: auto; }
  table { width: 100%; border-collapse: collapse; text-align: left; }
  td, th { border-bottom: 1px solid #ebefea; padding: .65rem; vertical-align: top; }
  td:first-child, th { white-space: nowrap; }
  code { overflow-wrap: anywhere; }
  .pass, .passed { color: #165c42; }
  .regression, .failed { color: #9b2528; }
  .inconclusive { color: #805109; }
  p { overflow-wrap: anywhere; }
`;

function shell(title, content, refresh = false) {
  return `<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    ${refresh ? '<meta http-equiv="refresh" content="3">' : ""}
    <title>${escape(title)}</title><style>${styles}</style><main>${content}</main></html>`;
}

export function indexPage(jobs, promotion) {
  const visible = jobs.filter(job => !job.ignored).reverse();
  const active = visible.some(job => ["queued", "running"].includes(job.status));
  const rows = visible.map(job => `<tr>
    <td>${job.kind !== "baseline" ? `<a href="/runs/${job.id}">${job.id.slice(0, 8)}</a>` : job.id.slice(0, 8)}</td>
    <td>${escape(job.kind)}</td><td>${escape(job.event?.flag)}</td><td>${escape(job.error ?? job.status)}</td>
    <td>${escape(job.createdAt)}</td></tr>`).join("");
  return shell("Toggle staging gate", `
    <header><h1>Toggle staging gate</h1>
    <p><strong class="${promotion.verdict}">${escape(promotion.verdict.toUpperCase())}</strong> · ${escape(promotion.reason)}</p></header>
    <section><h2>Run history</h2><div class="table"><table>
    <thead><tr><th>Run</th><th>Trigger</th><th>Flag</th><th>Status</th><th>Queued (UTC)</th></tr></thead>
    <tbody>${rows}</tbody></table></div></section>`, active);
}

export function replayResult(report, originalCase) {
  const replay = report.cases.find(item => item.kind === "replay");
  if (!replay) return;
  const verified = replay.verified === true;
  const reproduced = originalCase?.verified === true && originalCase.status === "failed" &&
    verified && replay.status === "failed" && replay.error === originalCase.error;
  return { label: reproduced ? "Reproduced" : "Not reproduced", flags: replay.flags, verified };
}

export function reportPage(report, promotion, job) {
  const active = job && ["queued", "running"].includes(job.status);
  const rows = report.cases.map(item => {
    const artifacts = [item.screenshot, item.trace].filter(Boolean)
      .map(path => `<a href="/runs/${report.id}/artifacts/${path}">${path.endsWith(".zip") ? "Trace" : "Screenshot"}</a>`).join(" · ");
    const flags = Object.entries(item.flags).map(([name, enabled]) => `${escape(name)}=${enabled ? "on" : "off"}`).join(", ");
    const errors = [item.error, item.evidenceError, ...(item.cleanupErrors ?? [])].filter(Boolean).map(escape).join("<br>");
    const verification = item.verified ? "<br>Flags verified" : item.kind === "replay" ? "<br>Flags unverified" : "";
    return `<tr id="${escape(item.id)}"><td><code>${escape(item.id)}</code></td><td>${escape(item.kind)}</td>
      <td class="${escape(item.status)}">${escape(item.status)}${verification}</td>
      <td>${flags}</td><td>${artifacts}${errors ? `<p>${errors}</p>` : ""}</td></tr>`;
  }).join("");
  const result = promotion?.runId === report.id ? promotion : report;
  const coverage = report.coverage
    ? `<p>${report.coverage.covered} / ${report.coverage.total} pair settings observed across ${report.coverage.flags} flags.</p>` : "";
  const change = report.change ? `<p><code>${escape(report.change.flag)}</code> changed from ${report.change.before ? "on" : "off"} to ${report.change.after ? "on" : "off"}.</p>` : "";
  const pair = report.pair ? `<p>Confirmed pair <code>${report.pair.flags.map(escape).join(" + ")}</code> with other flags held fixed.
    ${[["Both on", "both"], ["Changed flag only", "flagOnly"], ["Companion only", "companionOnly"], ["Both off", "neither"]]
      .map(([label, key]) => `<a href="#${escape(report.pair[key])}">${label}</a>`).join(" · ")}</p>` : "";
  const replay = report.replayOf ? `<p><a href="/runs/${report.replayOf.runId}">Original run</a> · <code>${escape(report.replayOf.caseId)}</code></p>` : "";
  const status = job
    ? `<p role="status"><strong>${escape(active ? job.status.toUpperCase() : "INCONCLUSIVE")}</strong>
      ${job.error ? ` · ${escape(job.error)}` : ""}</p>
      ${report.planned.length ? `<p>${report.planned.filter(id => report.cases.some(item => item.id === id)).length} / ${report.planned.length} planned cases complete.</p>` : ""}`
    : report.replayOf
      ? `<p><strong>${escape(report.replayResult?.label ?? "Replay incomplete")}</strong> · ${escape(report.reason)}</p>`
      : `<p><strong class="${escape(result.verdict)}">${escape(result.verdict.toUpperCase())}</strong> · ${escape(result.reason)}</p>`;
  return shell("Toggle run report", `
    <a href="/">Run history</a>
    <header><h1>${report.replayOf || job?.kind === "replay" ? "Replay" : "Staging check"}</h1>
    ${status}
    ${!job && !report.replayOf && promotion?.runId !== report.id ? "<p>Historical run. Promotion uses the latest suite.</p>" : ""}
    ${change}${replay}${coverage}${pair}
    ${report.deployment ? `<p>Deployment <code>${escape(report.deployment)}</code></p>` : ""}
    ${report.snapshot?.fingerprint ? `<p>Snapshot <code>${escape(report.snapshot.fingerprint)}</code></p>` : ""}</header>
    ${rows ? `<section><h2>Cases</h2><div class="table"><table><thead>
    <tr><th>Case</th><th>Type</th><th>Result</th><th>Expected flags</th><th>Evidence</th></tr>
    </thead><tbody>${rows}</tbody></table></div></section>` : ""}`, active);
}
