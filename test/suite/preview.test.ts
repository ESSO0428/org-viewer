import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";

suite("Preview Panel Test Suite", () => {
  let dir: string;

  suiteSetup(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "org-viewer-"));
    fs.writeFileSync(path.join(dir, "a.md"), "# A");
    fs.writeFileSync(path.join(dir, "b.md"), "# B");
  });

  setup(() => vscode.commands.executeCommand("workbench.action.closeAllEditors"));
  suiteTeardown(() => fs.rmSync(dir, { recursive: true, force: true }));

  const open = async (name: string) => {
    const document = await vscode.workspace.openTextDocument(path.join(dir, name));
    await vscode.window.showTextDocument(document, vscode.ViewColumn.One);
    await settle();
  };
  const previewToSide = async () => {
    await vscode.commands.executeCommand("orgViewerCommunity.showPreviewToSide");
    await settle();
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 500));
  const previews = () =>
    vscode.window.tabGroups.all
      .flatMap((group) => group.tabs)
      .filter((tab) => tab.input instanceof vscode.TabInputWebview);

  test("should preview Markdown files that have another language", async () => {
    await open("a.md");
    const { document } = vscode.window.activeTextEditor!;
    await vscode.languages.setTextDocumentLanguage(document, "plaintext");
    await previewToSide();
    assert.deepStrictEqual(previews().map((tab) => tab.label), ["Preview: a.md"]);
  });

  test("should reopen a preview that was closed after following another file", async () => {
    await open("a.md");
    await previewToSide();
    await open("b.md");
    await vscode.window.tabGroups.close(previews());
    await previewToSide();
    assert.deepStrictEqual(previews().map((tab) => tab.label), ["Preview: b.md"]);
  });

  test("should bring the preview to the front when it is behind another tab", async () => {
    await open("a.md");
    await previewToSide();
    const notes = await vscode.workspace.openTextDocument({ content: "notes" });
    await vscode.window.showTextDocument(notes, vscode.ViewColumn.Two);
    await open("b.md");
    await previewToSide();
    assert.deepStrictEqual(
      previews().map((tab) => [tab.label, tab.isActive]),
      [["Preview: b.md", true]]
    );
  });
});
