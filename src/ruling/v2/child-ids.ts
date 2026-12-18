function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Collects child component ids from a `children` or `child` prop. */
export function childIds(children: unknown): string[] {
  if (Array.isArray(children)) {
    return children.filter((entry): entry is string => typeof entry === "string");
  }
  if (isRecord(children) && typeof children.componentId === "string") {
    return [children.componentId];
  }
  if (typeof children === "string" && children !== "") {
    return [children];
  }
  return [];
}
