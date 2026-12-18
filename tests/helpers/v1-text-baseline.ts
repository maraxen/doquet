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

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
};

/** Decode `&amp;`, `&lt;`, `&gt;`, `&quot;`, `&#39;`, and numeric character references. */
export function decodeHtmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (match, body: string) => {
    if (body[0] === "#") {
      const code =
        body[1] === "x" || body[1] === "X"
          ? Number.parseInt(body.slice(2), 16)
          : Number.parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code < 0) return match;
      try {
        return String.fromCodePoint(code);
      } catch {
        return match;
      }
    }
    if (body === "amp") return NAMED_ENTITIES.amp!;
    const named = NAMED_ENTITIES[body];
    return named ?? match;
  });
}

/** Strip tags, decode entities, and collapse whitespace so comparison uses visible text. */
export function visibleTextFromHtml(html: string): string {
  const stripped = html.replace(/<[^>]*>/g, " ");
  return decodeHtmlEntities(stripped).replace(/\s+/g, " ").trim();
}

function normalizeShown(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Packet strings that appear in the decoded visible text of `html`. */
export function appearingInVisibleText(strings: readonly string[], html: string): string[] {
  const visible = visibleTextFromHtml(html);
  return strings.filter((text) => visible.includes(normalizeShown(text))).sort();
}

/** Packet strings that do not appear in the decoded visible text of `html`. */
export function missingFromVisibleText(strings: readonly string[], html: string): string[] {
  const visible = visibleTextFromHtml(html);
  return strings.filter((text) => !visible.includes(normalizeShown(text))).sort();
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
