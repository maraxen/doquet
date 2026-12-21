/**
 * RFC 6901 JSON Pointer helpers for the A2UI 1.0 data model.
 *
 * `""` names the whole document. `~1` is `/` and `~0` is `~`.
 */

function decodeSegment(segment: string): string {
  return segment.replace(/~1/g, "/").replace(/~0/g, "~");
}

function pointerSegments(pointer: string): string[] | undefined {
  if (pointer === "") return [];
  if (!pointer.startsWith("/")) return undefined;
  return pointer.slice(1).split("/").map(decodeSegment);
}

function isIndex(segment: string): boolean {
  return /^(0|[1-9][0-9]*)$/.test(segment);
}

const FORBIDDEN_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);

function isForbiddenSegment(segment: string): boolean {
  return FORBIDDEN_SEGMENTS.has(segment);
}

function ownValue(record: object, segment: string): unknown {
  if (!Object.prototype.hasOwnProperty.call(record, segment)) return undefined;
  return (record as Record<string, unknown>)[segment];
}

/**
 * Reads `pointer` from `data`. A missing segment yields `undefined`.
 * Never throws on a missing path.
 */
export function getPointer(data: unknown, pointer: string): unknown {
  const segments = pointerSegments(pointer);
  if (segments === undefined) return undefined;
  let current: unknown = data;
  for (const segment of segments) {
    if (isForbiddenSegment(segment)) return undefined;
    if (current === null || current === undefined) return undefined;
    if (Array.isArray(current)) {
      if (!isIndex(segment)) return undefined;
      const index = Number(segment);
      if (index >= current.length) return undefined;
      current = current[index];
      continue;
    }
    if (typeof current !== "object") return undefined;
    if (!Object.prototype.hasOwnProperty.call(current, segment)) return undefined;
    current = ownValue(current, segment);
  }
  return current;
}

function childContainer(nextSegment: string): Record<string, unknown> | unknown[] {
  return isIndex(nextSegment) ? [] : {};
}

/**
 * Writes `value` at `pointer`, creating intermediate objects as needed.
 * Throws when a pointer walks into a non-object.
 */
export function setPointer(data: object, pointer: string, value: unknown): void {
  if (pointer === "") {
    throw new Error("Cannot set the whole document through setPointer");
  }
  const segments = pointerSegments(pointer);
  if (segments === undefined || segments.length === 0) {
    throw new Error(`Invalid JSON Pointer: ${pointer}`);
  }
  for (const segment of segments) {
    if (isForbiddenSegment(segment)) {
      throw new Error(`Forbidden JSON Pointer segment: ${segment}`);
    }
  }

  let current: unknown = data;
  for (let i = 0; i < segments.length - 1; i++) {
    const segment = segments[i]!;
    const next = segments[i + 1]!;
    if (current === null || typeof current !== "object") {
      throw new Error(`Cannot set pointer into a non-object at /${segments.slice(0, i).join("/")}`);
    }
    if (Array.isArray(current)) {
      if (!isIndex(segment)) {
        throw new Error(`Cannot set pointer into a non-object: array index expected, got ${segment}`);
      }
      const index = Number(segment);
      const existing = current[index];
      if (existing === undefined) {
        const created = childContainer(next);
        current[index] = created;
        current = created;
        continue;
      }
      if (existing === null || typeof existing !== "object") {
        throw new Error(`Cannot set pointer into a non-object at ${segment}`);
      }
      current = existing;
      continue;
    }
    const record = current as Record<string, unknown>;
    const existing = ownValue(record, segment);
    if (existing === undefined) {
      const created = childContainer(next);
      record[segment] = created;
      current = created;
      continue;
    }
    if (existing === null || typeof existing !== "object") {
      throw new Error(`Cannot set pointer into a non-object at ${segment}`);
    }
    current = existing;
  }

  const last = segments[segments.length - 1]!;
  if (current === null || typeof current !== "object") {
    throw new Error("Cannot set pointer into a non-object");
  }
  if (Array.isArray(current)) {
    if (!isIndex(last)) {
      throw new Error(`Cannot set pointer into a non-object: array index expected, got ${last}`);
    }
    current[Number(last)] = value;
    return;
  }
  (current as Record<string, unknown>)[last] = value;
}
