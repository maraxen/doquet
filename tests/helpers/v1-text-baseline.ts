import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export type V1TextBaseline = {
  unruled: string[];
  ruled: string[];
};

export function baselinePath(fixturePath: string): string {
  return fixturePath.replace(/\.json$/, ".v1-text.json");
}

export function writeBaselinesEnabled(): boolean {
  return process.env.DOQUET_WRITE_BASELINES === "1";
}

/** Writes the baseline when DOQUET_WRITE_BASELINES=1; otherwise reads the committed file. */
export function readOrWriteBaseline(path: string, current: V1TextBaseline): V1TextBaseline {
  const normalized: V1TextBaseline = {
    unruled: [...current.unruled].sort(),
    ruled: [...current.ruled].sort(),
  };
  if (writeBaselinesEnabled()) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(normalized, null, 2)}\n`, "utf8");
    return normalized;
  }
  if (!existsSync(path)) {
    throw new Error(`Missing v1 text baseline ${path}`);
  }
  return JSON.parse(readFileSync(path, "utf8")) as V1TextBaseline;
}
