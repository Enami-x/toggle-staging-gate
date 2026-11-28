import { baselineCases, coverage } from "./matrix.mjs";
import { transitionFor } from "./transition.mjs";
import { verdict } from "./verdict.mjs";

const sameFailure = (first, next) => next.status === "failed" && next.error === first.error;
const initialVerdict = { verdict: "inconclusive", reason: "The check is running" };

function requireSupportedFlagCount(snapshot) {
  const count = snapshot.flags.length;
  if (count < 1 || count > 10) {
    throw new Error(`Expected 1–10 tagged Boolean flags, found ${count}`);
  }
}

export class Runner {
  constructor({ store, flagsmith, getDeployment, runCase }) {
    this.store = store;
    this.flagsmith = flagsmith;
    this.getDeployment = getDeployment;
    this.runCase = runCase;
    this.worker = null;
  }

  start() {
    if (!this.worker) {
      this.worker = this.drain().finally(() => {
        this.worker = null;
        if (this.store.state.jobs.some(job => job.status === "queued")) this.start();
      });
      this.worker.catch(error => console.error("Runner worker error", error.message));
    }
    return this.worker;
  }

  async drain() {
    for (const identity of [...this.store.state.identities]) {
      try {
        await this.flagsmith.deleteIdentity(identity.id, identity.identifier);
        this.store.state.identities = this.store.state.identities.filter(item => item !== identity);
        this.store.save();
      } catch (error) {
        console.error("Could not clean up", identity.identifier, error.message);
      }
    }
    let job;
    while ((job = this.store.state.jobs.find(item => item.status === "queued"))) {
      job.status = "running";
      this.store.save();
      try {
        await this.process(job);
        job.status = "done";
      } catch (error) {
        job.status = "done";
        job.error = error.message;
        console.error("Job", job.id, error.message);
      }
      this.store.save();
    }
  }

  superseded(sequence, snapshot) {
    const ids = new Set(snapshot.flags.map(flag => flag.id));
    return this.store.state.jobs.some(job => job.sequence > sequence && job.event &&
      job.event.environmentId === snapshot.environmentId && ids.has(job.event.featureId));
  }

  async freshness(report) {
    if (this.superseded(report.sequence, report.snapshot)) {
      return { fresh: false, reason: "A newer tagged flag change arrived" };
    }
    try {
      const [snapshot, deployment] = await Promise.all([this.flagsmith.snapshot(), this.getDeployment()]);
      if (this.superseded(report.sequence, snapshot) || snapshot.fingerprint !== report.snapshot.fingerprint ||
        deployment !== report.deployment) {
        return { fresh: false, reason: "The staging deployment or flag snapshot changed" };
      }
      return { fresh: true };
    } catch (error) {
      return { fresh: false, reason: `Could not verify freshness: ${error.message}` };
    }
  }

  async process(job) {
    if (job.kind === "baseline") {
      const snapshot = await this.flagsmith.snapshot();
      requireSupportedFlagCount(snapshot);
      if (snapshot.fingerprint !== this.store.state.observed?.fingerprint) this.store.state.transition = null;
      this.store.state.observed = snapshot;
      job.baseline = { flags: snapshot.values, fingerprint: snapshot.fingerprint };
      this.store.save();
      return;
    }

    const report = {
      id: job.id, sequence: job.sequence, trigger: job.kind, event: job.event,
      startedAt: new Date().toISOString(), cases: [], planned: [], ...initialVerdict,
    };
    if (job.kind === "replay") report.replayOf = { runId: job.runId, caseId: job.caseId };

    try {
      report.snapshot = await this.flagsmith.snapshot();
      if (job.event && (job.event.environmentId !== report.snapshot.environmentId ||
        !report.snapshot.flags.some(flag => flag.id === job.event.featureId && flag.name === job.event.flag))) {
        job.ignored = "The event did not match a tagged Boolean staging flag";
        return;
      }
      requireSupportedFlagCount(report.snapshot);
      if (job.kind === "replay") {
        await this.replay(job, report);
      } else {
        const { observed, transition: last } = this.store.state;
        let transition;
        try {
          transition = transitionFor(job.event, observed, report.snapshot, last);
        } finally {
          this.store.state.observed = report.snapshot;
          this.store.state.transition = transition ?? (last?.fingerprint === report.snapshot.fingerprint ? last : null);
          this.store.save();
        }
        report.change = transition.change;
        report.deployment = await this.getDeployment();
        await this.suite(report, transition);
      }
    } catch (error) {
      report.reason = error.message;
    }
    report.finishedAt = new Date().toISOString();
    this.store.writeReport(report);
    job.report = report.id;
    if (!report.replayOf) this.store.state.latestRun = report.id;
    console.info("Run", report.id, report.trigger, report.verdict, report.reason);
  }

  async run(report, testCase) {
    const directory = this.store.runDir(report.id);
    const result = await this.runCase(testCase, report.snapshot.flags, directory, report.deployment);
    report.cases.push(result);
    this.store.writeReport(report);
    return result;
  }

  async suite(report, transition) {
    const names = Object.keys(report.snapshot.values);
    const plan = baselineCases(transition.previous, report.snapshot.values);
    report.planned = plan.map(testCase => testCase.id);
    for (const testCase of plan) {
      if (this.superseded(report.sequence, report.snapshot)) break;
      await this.run(report, testCase);
    }
    const executed = report.cases.filter(item => item.kind === "pairwise" && item.verified);
    report.coverage = coverage(names, executed.map(item => item.flags));

    if (report.cases.find(item => item.id === "previous")?.status === "passed" &&
      !this.superseded(report.sequence, report.snapshot)) {
      const suspects = report.cases.filter(item => item.status === "failed" &&
        item.flags[report.change.flag] === report.change.after);
      for (const candidate of suspects) {
        if (await this.confirm(report, candidate)) break;
      }
    }
    const freshness = await this.freshness(report);
    Object.assign(report, verdict({ ...report, ...freshness }));
  }

  async confirm(report, candidate) {
    const { flag, before, after } = report.change;
    const diagnostic = (suffix, flags) => this.run(report, {
      id: `${candidate.id}-${suffix}`, kind: "diagnostic", flags,
    });
    const repeat = await diagnostic("repeat", candidate.flags);
    if (!sameFailure(candidate, repeat)) return false;
    const reverted = await diagnostic("reverted", { ...candidate.flags, [flag]: before });
    if (reverted.status !== "passed") return false;
    report.regression = { caseId: candidate.id, repeat: repeat.id, reverted: reverted.id };
    if (!after) return true;

    const companions = Object.keys(candidate.flags).filter(name => name !== flag && candidate.flags[name]);
    // Prefer companions that differ from the staging candidate baseline.
    companions.sort((a, b) => Number(report.snapshot.values[a]) - Number(report.snapshot.values[b]));
    for (const [index, companion] of companions.entries()) {
      if (this.superseded(report.sequence, report.snapshot)) break;
      const flagOnly = await diagnostic(`pair-${index + 1}-flag-only`, { ...candidate.flags, [companion]: false });
      if (flagOnly.status !== "passed") continue;
      const neither = await diagnostic(`pair-${index + 1}-neither`, { ...flagOnly.flags, [flag]: false });
      if (neither.status === "passed") {
        report.pair = {
          flags: [flag, companion], both: repeat.id, companionOnly: reverted.id, flagOnly: flagOnly.id, neither: neither.id,
        };
        break;
      }
    }
    return true;
  }

  async replay(job, report) {
    const source = this.store.report(job.runId);
    const testCase = source?.cases.find(item => item.id === job.caseId);
    if (!testCase || !source.finishedAt || source.snapshot.catalog !== report.snapshot.catalog ||
      source.snapshot.environmentId !== report.snapshot.environmentId) {
      throw new Error("The saved case and current flag catalog do not match");
    }
    report.deployment = await this.getDeployment();
    report.planned = ["replay"];
    const result = await this.run(report, { id: "replay", kind: "replay", flags: testCase.flags });
    report.reason = `Replay ${result.status} on deployment ${report.deployment}`;
  }

  async promotion() {
    const id = this.store.state.latestRun;
    const report = id && this.store.report(id);
    if (!report) return { verdict: "inconclusive", reason: "No suite has completed", hold: true };
    let result = { verdict: report.verdict, reason: report.reason };
    if (report.verdict !== "inconclusive") {
      const freshness = report.invalidated ?? await this.freshness(report);
      if (!freshness.fresh) {
        // A newer deployment or snapshot permanently supersedes this report.
        if (!freshness.reason.startsWith("Could not verify")) {
          report.invalidated = freshness;
          this.store.writeReport(report);
        }
        result = { verdict: "inconclusive", reason: freshness.reason };
      }
    }
    if (id !== this.store.state.latestRun) return this.promotion();
    return { ...result, hold: result.verdict !== "pass", runId: id, deployment: report.deployment, snapshot: report.snapshot?.fingerprint };
  }
}
