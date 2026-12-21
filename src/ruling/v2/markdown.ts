import { isSafeUrl } from "./load";

export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function unescapeHtml(text: string): string {
  return text
    .replaceAll("&quot;", '"')
    .replaceAll("&gt;", ">")
    .replaceAll("&lt;", "<")
    .replaceAll("&amp;", "&");
}

function restoreSlots(text: string, slots: string[]): string {
  let out = text;
  for (let i = 0; i <= slots.length; i++) {
    if (!/\u0000\d+\u0000/.test(out)) break;
    out = out.replace(/\u0000(\d+)\u0000/g, (_match, index: string) => slots[Number(index)] ?? "");
  }
  return out;
}

function formatInline(escaped: string): string {
  const slots: string[] = [];
  const stash = (html: string): string => {
    const token = `\u0000${slots.length}\u0000`;
    slots.push(html);
    return token;
  };

  let out = escaped.replace(/`([^`]+)`/g, (_match, code: string) => stash(`<code>${code}</code>`));

  out = out.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_match, label: string, url: string) => {
    const resolved = unescapeHtml(url);
    if (isSafeUrl(resolved)) {
      return stash(
        `<a href="${escapeHtml(resolved)}" rel="noopener noreferrer" target="_blank">${label}</a>`,
      );
    }
    return label;
  });

  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/\*([^*]+)\*/g, "<em>$1</em>");

  return restoreSlots(out, slots);
}

/**
 * Escapes HTML, then renders a small markdown subset.
 * The returned string is safe to pass to `{@html}`.
 */
export function renderMarkdown(source: string): string {
  const escaped = escapeHtml(source.replaceAll("\u0000", ""));
  const lines = escaped.split("\n");
  const blocks: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (line.trim() === "") {
      i += 1;
      continue;
    }

    if (line.startsWith("```")) {
      const fence: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? "").startsWith("```")) {
        fence.push(lines[i] ?? "");
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push(`<pre><code>${fence.join("\n")}</code></pre>`);
      continue;
    }

    if (line.startsWith("- ")) {
      const items: string[] = [];
      while (i < lines.length && (lines[i] ?? "").startsWith("- ")) {
        items.push(`<li>${formatInline((lines[i] ?? "").slice(2))}</li>`);
        i += 1;
      }
      blocks.push(`<ul>${items.join("")}</ul>`);
      continue;
    }

    const para: string[] = [];
    while (
      i < lines.length &&
      (lines[i] ?? "").trim() !== "" &&
      !(lines[i] ?? "").startsWith("```") &&
      !(lines[i] ?? "").startsWith("- ")
    ) {
      para.push(lines[i] ?? "");
      i += 1;
    }
    blocks.push(`<p>${formatInline(para.join(" "))}</p>`);
  }

  return blocks.join("");
}
