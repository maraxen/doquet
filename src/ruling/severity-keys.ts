const DEFAULT_SEVERITIES = ["clear", "mild"];

/**
 * Map the `c` / `m` shortcut keys to an item's first / second severity. Returns null when
 * the key is not c/m or the item has no severity at that position (the key is a no-op).
 */
export function severityForKey(key: string, severities: string[] | undefined): string | null {
  const index = key === "c" ? 0 : key === "m" ? 1 : -1;
  if (index < 0) return null;
  return (severities ?? DEFAULT_SEVERITIES)[index] ?? null;
}
