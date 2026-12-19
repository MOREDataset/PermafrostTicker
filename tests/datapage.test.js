import test from "node:test";
import assert from "node:assert/strict";
import { availabilityChart, cellAt, level, FULL } from "../web/src/lib/availability.js";
import { section, mdToHtml } from "../web/src/lib/minimd.js";

test("availability: levels, rows from each station's first day, pointer lookup", () => {
  assert.equal(FULL, 77);
  assert.deepEqual([0, 1, 76, 77, 96].map(level), ["none", "part", "part", "full", "full"]);
  const rows = [
    { id: "A", first_day: "2026-08-13", n: [50, 96, 96, 0, 0, 96] },
    { id: "B", first_day: "2026-08-16", n: [96, 96, 96] },
  ];
  const c = availabilityChart(rows, { width: 600, labelW: 60, rowH: 10, rowGap: 6, top: 20 });
  assert.equal(c.first, "2026-08-13");
  assert.equal(c.days, 6);
  // A: part, full run, (silent: track only), full; B starts three days later
  assert.equal((c.svg.match(/class="av-part"/g) || []).length, 1);
  assert.equal((c.svg.match(/class="av-full"/g) || []).length, 3);
  assert.equal((c.svg.match(/class="av-none"/g) || []).length, 2);
  assert.match(c.svg, /role="img" aria-label="Data availability, 2026-08-13 to 2026-08-18\. A: 3 complete days of 6, 2 without records; B: 3 complete days of 3, 0 without records\."/);
  const mid = (k) => 60 + (k + 0.5) * c.cellW;
  assert.deepEqual(cellAt(c, mid(3), 25), { row: "A", day: "2026-08-16", n: 0 });
  assert.deepEqual(cellAt(c, mid(1), 20 + 16 + 5), { row: "B", day: "2026-08-14", n: null }); // before B's first record
  assert.deepEqual(cellAt(c, mid(4), 20 + 16 + 5), { row: "B", day: "2026-08-17", n: 96 });
  assert.equal(cellAt(c, mid(1), 20 + 12), null); // in the gap between the rows
  assert.equal(availabilityChart([]).svg, "");
});

test("availability: escapes station names", () => {
  const c = availabilityChart([{ id: "<x>", first_day: "2026-01-01", n: [96] }]);
  assert.ok(!c.svg.includes("<x>"));
  assert.match(c.svg, /&lt;x&gt;/);
});

const MD = `# Title

Intro with a link https://example.org/a_b/. And \`code\`.

## Methods

1. **Source.** From https://gwscientific.com/remote/UND_DOT_RWIS/. Logger clocks.
2. **Range checks.** Values <b>outside</b> are blanked.

## Known issues

- **A, depth:** swapped.

| File | Contents |
| --- | --- |
| \`x.csv\` | One row |

\`\`\`bibtex
@misc{a, title = {<T>}}
\`\`\`

## How to cite
Text.`;

test("minimd: sections and the few Markdown forms the README uses, all escaped", () => {
  const m = section(MD, "Methods");
  assert.ok(m.startsWith("1. **Source.**"));
  assert.ok(!m.includes("Known issues"));
  assert.equal(section(MD, "Nothing"), "");
  const h = mdToHtml(m);
  assert.match(h, /^<ol><li><b>Source\.<\/b> From <a href="https:\/\/gwscientific\.com\/remote\/UND_DOT_RWIS\/" target="_blank" rel="noopener">https:\/\/gwscientific\.com\/remote\/UND_DOT_RWIS\/<\/a>\. Logger clocks\.<\/li>/);
  assert.match(h, /Values &lt;b&gt;outside&lt;\/b&gt; are blanked/);
  const all = mdToHtml(MD);
  assert.match(all, /<h2>Title<\/h2>/);
  assert.match(all, /<h3>Methods<\/h3>/);
  assert.match(all, /<p>Intro with a link <a href="https:\/\/example\.org\/a_b\/"[^>]*>https:\/\/example\.org\/a_b\/<\/a>\. And <code>code<\/code>\.<\/p>/);
  assert.match(all, /<ul><li><b>A, depth:<\/b> swapped\.<\/li><\/ul>/);
  assert.match(all, /<th scope="col">File<\/th><th scope="col">Contents<\/th>/);
  assert.match(all, /<td><code>x\.csv<\/code><\/td><td>One row<\/td>/);
  assert.match(all, /<pre class="code" tabindex="0" data-lang="bibtex"><code>@misc\{a, title = \{&lt;T&gt;\}\}<\/code><\/pre>/);
});
