export class JourneyFailure extends Error {
  constructor(message) {
    super(message);
    this.name = "JourneyFailure";
  }
}

export const allFlagsMatch = (expected, observed) =>
  observed != null && Object.entries(expected).every(([name, enabled]) =>
    Object.hasOwn(observed, name) && observed[name] === enabled,
  );

export function verdict({ fresh, reason, planned, cases, coverage, regression }) {
  if (!fresh) return { verdict: "inconclusive", reason: reason || "Snapshot freshness could not be verified" };
  const passed = id => cases.some(item => item.id === id && item.status === "passed" && item.verified);
  if (!passed("previous")) {
    return { verdict: "inconclusive", reason: "The previous baseline did not pass" };
  }
  if (regression) {
    return { verdict: "regression", reason: `Failure in ${regression.caseId} reproduced and passed after reverting the changed flag` };
  }
  if (coverage.covered === coverage.total && planned.every(passed)) {
    return { verdict: "pass", reason: "Both baselines and every planned pairwise case passed with verified flags" };
  }
  return { verdict: "inconclusive", reason: "Some planned cases did not pass with verified flags or a failure could not be attributed to the change" };
}
