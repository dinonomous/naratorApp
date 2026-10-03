export function isValidVersion(v: string): boolean {
  return /^\d+(\.\d+)*$/.test(v);
}

// Numeric dot-by-dot compare ("2026.10.1" > "2026.9.1"), not string compare.
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}
