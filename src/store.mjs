import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function saveJson(path, value) {
  const temp = `${path}.tmp`;
  writeFileSync(temp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  renameSync(temp, path);
}

export class Store {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.path = join(dataDir, "state.json");
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    this.state = existsSync(this.path) ? readJson(this.path) : {
      jobs: [], observed: null, transition: null, latestRun: null, identities: [],
    };
    for (const job of this.state.jobs) {
      if (job.status === "running") {
        const report = this.report(job.id);
        job.status = report?.finishedAt ? "done" : "queued";
        if (report?.finishedAt) {
          job.report = report.id;
          if (!report.replayOf) this.state.latestRun = job.id;
        }
      }
    }
    this.save();
  }

  save() {
    saveJson(this.path, this.state);
  }

  enqueue(task) {
    const existing = task.event && this.state.jobs.find(job => job.event?.key === task.event.key);
    if (existing) return { job: existing, duplicate: true };

    const job = {
      ...task, id: randomUUID(), status: "queued", createdAt: new Date().toISOString(),
      sequence: this.state.jobs.length + 1,
    };
    this.state.jobs.push(job);
    this.save();
    return { job, duplicate: false };
  }

  runDir(id) {
    return join(this.dataDir, "runs", id);
  }

  report(id) {
    const path = join(this.runDir(id), "report.json");
    return existsSync(path) ? readJson(path) : null;
  }

  writeReport(report) {
    const dir = this.runDir(report.id);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    saveJson(join(dir, "report.json"), report);
  }
}
