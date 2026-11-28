export function transitionFor(event, observed, current, lastTransition) {
  const matches = observed?.environmentId === current.environmentId && observed.catalog === current.catalog &&
    observed.surroundings === current.surroundings;
  const changed = matches ? current.flags.filter(flag => flag.enabled !== observed.values[flag.name]) : [];
  let flag;
  let before;

  if (event) {
    flag = current.flags.find(item => item.id === event.featureId && item.name === event.flag);
    if (!flag || event.environmentId !== current.environmentId) return null;
    if (flag.enabled !== event.after) throw new Error("The webhook candidate was superseded before it could be tested");
    if (observed && (!matches || changed.some(item => item.id !== flag.id))) {
      throw new Error("Other staging settings changed since the previous snapshot");
    }
    before = event.before ?? (changed.length === 1 ? observed.values[flag.name] : null);
    if (before === null) throw new Error("The webhook omitted the previous value and no matching baseline is saved");
  } else {
    if (!observed) throw new Error("Capture the staging baseline before changing a flag");
    if (!matches || changed.length > 1) throw new Error("The catalog or more than one staging default changed since the baseline");
    if (changed.length === 0) {
      if (lastTransition?.fingerprint === current.fingerprint) return lastTransition;
      throw new Error("No tagged Boolean flag changed since the baseline");
    }
    [flag] = changed;
    before = observed.values[flag.name];
  }

  return {
    fingerprint: current.fingerprint,
    change: { flag: flag.name, before, after: flag.enabled },
    previous: { ...current.values, [flag.name]: before },
  };
}
