export function pairwise(names) {
  if (new Set(names).size !== names.length || names.length < 1 || names.length > 10) {
    throw new Error("Pairwise coverage needs 1–10 distinct Boolean flags");
  }

  // Each column is on in row zero and a distinct pair of the five remaining rows.
  // Distinct columns share an on row and an off row, and each has its own on row.
  const columns = [];
  for (let first = 1; first < 6; first++) {
    for (let second = first + 1; second < 6; second++) {
      columns.push(new Set([0, first, second]));
    }
  }

  const rows = Array.from({ length: 6 }, (_, row) => names.map((_, index) => columns[index].has(row)));
  const uniqueRows = new Map(rows.map(values => [JSON.stringify(values), values]));
  return [...uniqueRows.values()].map(values =>
    Object.fromEntries(names.map((name, index) => [name, values[index]])),
  );
}

export function coverage(names, rows) {
  let covered = 0;
  for (let first = 0; first < names.length; first++) {
    for (let second = first + 1; second < names.length; second++) {
      const settings = new Set(rows.map(row => JSON.stringify([row[names[first]], row[names[second]]])));
      covered += settings.size;
    }
  }
  return { flags: names.length, covered, total: 2 * names.length * (names.length - 1) };
}

export function baselineCases(previous, candidate) {
  return [
    { id: "previous", kind: "baseline", flags: previous },
    { id: "candidate", kind: "baseline", flags: candidate },
    ...pairwise(Object.keys(candidate)).map((flags, index) => ({
      id: `pairwise-${index + 1}`, kind: "pairwise", flags,
    })),
  ];
}
