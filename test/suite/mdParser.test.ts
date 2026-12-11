import * as assert from "assert";

import { mdToHtml as parse } from "../../src/parsers/mdParser";

// Source lines for scroll sync are irrelevant here
const mdToHtml = async (md: string) => (await parse(md)).replace(/ data-line="[0-9]+"/g, "");

const INLINE = 'class="language-math math-inline"';
const DISPLAY = 'class="language-math math-display"';

suite("Markdown Parser Math Test Suite", () => {
  test("should parse $...$ as inline math", async () => {
    const result = await mdToHtml("where $h^2_{\\mathrm{SNP}}$ is");
    assert.ok(result.includes(`<code ${INLINE}>h^2_{\\mathrm{SNP}}</code>`), result);
  });

  test("should parse $$ blocks as display math without mangling LaTeX", async () => {
    const result = await mdToHtml("$$\n\\sum_i(y_i-\\hat y_i)^2 \\\\\n\\sum_i(y_i)\n$$");
    assert.ok(
      result.includes(`<pre><code ${DISPLAY}>\\sum_i(y_i-\\hat y_i)^2 \\\\\n\\sum_i(y_i)</code></pre>`),
      result
    );
  });

  test("should parse single-line $$...$$ as display math", async () => {
    const result = await mdToHtml("$$E = mc^2$$");
    assert.ok(result.includes(`<code ${DISPLAY}>E = mc^2</code>`), result);
  });

  test("should parse math in tables, headings, emphasis, lists and blockquotes", async () => {
    for (const md of [
      "| $x$ |\n|---|\n| 1 |",
      "# About $x$",
      "**bold（$x$）**",
      "- item $x$",
      "> quote $x$",
    ]) {
      const result = await mdToHtml(md);
      assert.ok(result.includes(`<code ${INLINE}>x</code>`), `${md} -> ${result}`);
    }
  });

  test("should parse $$ blocks inside lists and blockquotes", async () => {
    for (const md of ["- item\n\n  $$\n  x\n  $$\n\n  after", "> $$\n> x\n> $$\n>\n> after"]) {
      const result = await mdToHtml(md);
      assert.ok(result.includes(`<code ${DISPLAY}>x</code>`), `${md} -> ${result}`);
      assert.ok(result.includes("<p>after</p>"), `${md} -> ${result}`);
    }
  });

  test("should not swallow the document when $$ shares a line with content", async () => {
    for (const md of [
      "$$\\begin{aligned}\na\n\\end{aligned}$$\n\n# After",
      "$$\na$$\n\n# After\n\n$$\nb\n$$",
    ]) {
      const result = await mdToHtml(md);
      assert.ok(result.includes('<h1 id="after">After</h1>'), `${md} -> ${result}`);
      assert.ok(result.includes(DISPLAY), `${md} -> ${result}`);
    }
  });

  test("should not swallow the document when $$ is unclosed", async () => {
    const result = await mdToHtml("text\n\n$$\nx = 1\n\n# After");
    assert.ok(result.includes('<h1 id="after">After</h1>'), result);
  });

  test("should leave currency, escaped dollars and code alone", async () => {
    for (const md of [
      "costs $5 and $10",
      "from $5-$10 each",
      "\\$x\\$",
      "`$x$`",
      "```sh\necho $A $B\n```",
    ]) {
      const result = await mdToHtml(md);
      assert.ok(!result.includes("language-math"), `${md} -> ${result}`);
    }
  });

  test("should still parse math next to currency", async () => {
    const result = await mdToHtml("costs $5, $x$ and $y$");
    assert.ok(result.includes(`costs $5, <code ${INLINE}>x</code>`), result);
    assert.ok(result.includes(`<code ${INLINE}>y</code>`), result);
  });
});
