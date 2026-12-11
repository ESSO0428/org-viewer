import * as assert from "assert";

import { mdToHtml } from "../../src/parsers/mdParser";

// Icons and attributes for other features are irrelevant here
const render = async (md: string) =>
  (await mdToHtml(md))
    .replace(/<svg[\s\S]*?<\/svg>/g, "<svg>")
    .replace(/ data-line="\d+"/g, "")
    .replace(/\n/g, "");

suite("GitHub Alerts Test Suite", () => {
  test("should render every alert type", async () => {
    for (const type of ["Note", "Tip", "Important", "Warning", "Caution"]) {
      assert.strictEqual(
        await render(`> [!${type.toUpperCase()}]\n> Some **text**`),
        `<div class="markdown-alert markdown-alert-${type.toLowerCase()}">` +
          `<p class="markdown-alert-title"><svg>${type}</p>` +
          `<p>Some <strong>text</strong></p></div>`
      );
    }
  });

  test("should ignore case, trailing spaces and Windows line endings", async () => {
    const expected = await render("> [!NOTE]\n> text");
    for (const md of ["> [!note]\n> text", "> [!NOTE]  \n> text", "> [!NOTE]\r\n> text"]) {
      assert.strictEqual(await render(md), expected, JSON.stringify(md));
    }
  });

  test("should use a custom title", async () => {
    const result = await render("> [!TIP] Read *this*\n> text");
    assert.ok(result.includes("<svg>Read <em>this</em></p><p>text</p>"), result);
  });

  test("should keep the rest of the content", async () => {
    const result = await render("> [!NOTE]\n>\n> - item\n>\n> ```js\n> x\n> ```\n>\n> > quote");
    assert.ok(result.includes("<svg>Note</p><ul><li>item</li></ul><pre>"), result);
    assert.ok(result.includes("<blockquote><p>quote</p></blockquote></div>"), result);
  });

  test("should leave other blockquotes alone", async () => {
    for (const md of ["> text", "> [!OTHER]\n> text", "> text [!NOTE]", "> `[!NOTE]`", "[!NOTE]"]) {
      const result = await render(md);
      assert.ok(!result.includes("markdown-alert"), `${md} -> ${result}`);
    }
  });
});
