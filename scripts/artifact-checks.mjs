// Ported unchanged from the earlier private pages package (artifact-target.mjs)
// (reshape, checkTitleAndRefs, checkPage, checkPaths).
const TITLE_LIMIT = 8192;
const MAX_FILES = 255;

export function reshape(html) {
  const head = html.match(/<head[^>]*>([\s\S]*?)<\/head>/i)?.[1];
  const body = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i)?.[1];
  if (head == null || body == null) throw new Error("input has no <head> or <body>");
  const keptHead = head
    .replace(/<meta\s+charset[^>]*>/gi, "")
    .replace(/<meta\s+name="viewport"[^>]*>/gi, "")
    .replace(/<meta\s+name="generator"[^>]*>/gi, "");
  const page = keptHead.trim() + "\n" + body.trim() + "\n";
  return page.replace(/(["'(])\/assets\//g, "$1assets/");
}

export function checkTitleAndRefs(page) {
  const problems = [];
  const at = page.search(/<title[\s>]/i);
  if (at < 0) problems.push("<title> is missing");
  else if (Buffer.byteLength(page.slice(0, at)) >= TITLE_LIMIT) problems.push(`<title> is beyond the first ${TITLE_LIMIT} bytes`);
  if (/["'`(]\/assets\//.test(page)) problems.push('absolute asset reference left: "/assets/');
  return problems;
}

export function checkPage(page) {
  const problems = [];
  // A tag name ends at whitespace, ">" or "/": `<header>` is page content, `<head>` is skeleton.
  for (const tag of ["!doctype", "html", "head", "body"]) {
    if (new RegExp(`<${tag}[\\s>/]`, "i").test(page)) problems.push(`document skeleton tag present: <${tag}`);
  }
  return [...problems, ...checkTitleAndRefs(page)];
}

export function checkPaths(paths) {
  const problems = [];
  for (const p of paths) {
    if (p.split("/").some((seg) => seg.startsWith("_"))) problems.push(`path segment starts with "_": ${p}`);
  }
  if (paths.length > MAX_FILES) problems.push(`more than ${MAX_FILES} files: ${paths.length}`);
  return problems;
}
