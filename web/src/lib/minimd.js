// Just enough Markdown for the data download's README.md, so the data page shows the methods from the
// same text the ZIP carries: headings, paragraphs, numbered and bulleted lists, tables, fenced code,
// **bold**, `code` and bare https links. Everything is escaped first; no raw HTML passes through.
import { esc } from "./escape.js";

/** The part of `md` under the heading `## title`, up to the next heading of that level or higher. */
export function section(md, title, level = 2) {
  const lines = md.split("\n");
  const head = new RegExp(`^#{1,${level}} `);
  const start = lines.findIndex((l) => l.trim() === `${"#".repeat(level)} ${title}`);
  if (start < 0) return "";
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (head.test(lines[i])) {
      end = i;
      break;
    }
  }
  return lines.slice(start + 1, end).join("\n").trim();
}

/** Inline marks on escaped text. */
function inline(text) {
  let s = esc(text);
  s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
  s = s.replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>");
  s = s.replace(/(^|[\s(])(https:\/\/[^\s<]+?)(?=[.,;:)]?(\s|$))/g, (_, pre, url) => `${pre}<a href="${url}" target="_blank" rel="noopener">${url}</a>`);
  return s;
}

const cells = (line) => line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());

/** Markdown to HTML. `shift` moves heading levels down (1: "## x" becomes <h3>). */
export function mdToHtml(md, { shift = 1 } = {}) {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const h = line.match(/^(#{1,6}) (.*)$/);
    if (h) {
      const n = Math.min(6, h[1].length + shift);
      out.push(`<h${n}>${inline(h[2])}</h${n}>`);
      i++;
      continue;
    }
    if (line.startsWith("```")) {
      const lang = line.slice(3).trim();
      const code = [];
      i++;
      while (i < lines.length && !lines[i].startsWith("```")) code.push(lines[i++]);
      i++;
      out.push(`<pre class="code" tabindex="0"${lang ? ` data-lang="${esc(lang)}"` : ""}><code>${esc(code.join("\n"))}</code></pre>`);
      continue;
    }
    if (line.startsWith("|")) {
      const rows = [];
      while (i < lines.length && lines[i].startsWith("|")) rows.push(lines[i++]);
      const [head, , ...body] = rows; // the second line is the |---| rule
      out.push(
        `<div class="scroll" tabindex="0"><table class="data md"><thead><tr>${cells(head).map((c) => `<th scope="col">${inline(c)}</th>`).join("")}</tr></thead>` +
          `<tbody>${body.map((r) => `<tr>${cells(r).map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`,
      );
      continue;
    }
    const ol = /^\d+\. /;
    const ul = /^- /;
    if (ol.test(line) || ul.test(line)) {
      const re = ol.test(line) ? ol : ul;
      const items = [];
      while (i < lines.length && re.test(lines[i])) items.push(lines[i++].replace(re, ""));
      const tag = re === ol ? "ol" : "ul";
      out.push(`<${tag}>${items.map((t) => `<li>${inline(t)}</li>`).join("")}</${tag}>`);
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,6} |```|\||\d+\. |- )/.test(lines[i])) para.push(lines[i++]);
    out.push(`<p>${inline(para.join(" "))}</p>`);
  }
  return out.join("\n");
}
