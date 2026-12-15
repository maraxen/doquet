export interface DiffToken {
  kind: "equal" | "del" | "ins";
  text: string;
}

/**
 * Word-level LCS diff for side-by-side prose rewrite preview.
 */
export function computeWordDiff(original: string, rewrite: string): DiffToken[] {
  const a = original.split(/(\s+)/).filter((t) => t.length > 0);
  const b = rewrite.split(/(\s+)/).filter((t) => t.length > 0);
  const m = a.length;
  const n = b.length;
  if (m === 0 && n === 0) return [];
  if (m * n > 25_000) {
    return [
      { kind: "del", text: original },
      { kind: "ins", text: rewrite },
    ];
  }
  const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        dp[i]![j] = dp[i + 1]![j + 1]! + 1;
      } else {
        dp[i]![j] = Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
      }
    }
  }
  const tokens: DiffToken[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      tokens.push({ kind: "equal", text: a[i]! });
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      tokens.push({ kind: "del", text: a[i]! });
      i++;
    } else {
      tokens.push({ kind: "ins", text: b[j]! });
      j++;
    }
  }
  while (i < m) tokens.push({ kind: "del", text: a[i++]! });
  while (j < n) tokens.push({ kind: "ins", text: b[j++]! });
  return tokens;
}
