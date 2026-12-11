import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";

import { findLinkedFile, parseLink } from "../../src/links";

suite("Links Test Suite", () => {
  test("should parse links", () => {
    const cases: [string, string, string, number?][] = [
      ["other.md", "other.md", ""],
      ["../a/other.md#some-heading", "../a/other.md", "some-heading"],
      ["%E6%96%87%E4%BB%B6.md#%E6%A8%99%E9%A1%8C", "文件.md", "標題"],
      ["my%20file.md", "my file.md", ""],
      ["src/a.ts:10", "src/a.ts", "", 10],
      ["src/a.ts#L10", "src/a.ts", "", 10],
      ["file:other.org", "other.org", ""],
      ["file:other.org::*Some%20heading", "other.org", "*Some heading"],
      ["file:other.org::10", "other.org", "", 10],
      ["file:///C:/a/b.md", "/C:/a/b.md", ""],
      ["100%.md", "100%.md", ""],
    ];
    for (const [href, file, fragment, line] of cases) {
      assert.deepStrictEqual(parseLink(href), { path: file, fragment, line }, href);
    }
  });

  test("should find files relative to the document", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "org-viewer-"));
    try {
      fs.mkdirSync(path.join(dir, "sub"));
      const other = path.join(dir, "sub", "other.md");
      fs.writeFileSync(other, "");
      const document = vscode.Uri.file(path.join(dir, "a.md"));

      for (const link of ["sub/other.md", "./sub/other.md", "sub/other", other.replace(/\\/g, "/")]) {
        const found = await findLinkedFile(link, document);
        assert.strictEqual(found?.fsPath, vscode.Uri.file(other).fsPath, link);
      }
      for (const link of ["missing.md", "sub"]) {
        assert.strictEqual(await findLinkedFile(link, document), null, link);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
