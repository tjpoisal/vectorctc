/** Preserve host hooks and make repeated setup idempotent without guessing ownership. */
export function mergeHookEntries(current: unknown, additions: unknown[]): unknown[] {
  if (current !== undefined && !Array.isArray(current)) throw new Error("Expected a hook array; existing configuration was not changed.");
  const entries = [...(current as unknown[] | undefined ?? [])];
  for (const addition of additions) {
    if (!entries.some((entry) => JSON.stringify(entry) === JSON.stringify(addition))) entries.push(addition);
  }
  return entries;
}
