import { existsSync, readFileSync } from "node:fs";

export type V1TextBaseline = {
  unruled: string[];
  ruled: string[];
};

export function baselinePath(fixturePath: string): string {
  return fixturePath.replace(/\.json$/, ".v1-text.json");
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

/** Reads a frozen v1 text baseline. The v1 renderer is gone, so baselines are never rewritten. */
export function readBaseline(path: string): V1TextBaseline {
  if (!existsSync(path)) {
    throw new Error(`Missing v1 text baseline ${path}`);
  }
  return JSON.parse(readFileSync(path, "utf8")) as V1TextBaseline;
}
