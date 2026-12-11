import * as assert from "assert";
import * as vscode from "vscode";

const findExtension = () =>
  vscode.extensions.all.find((ext) => ext.packageJSON.name === "org-viewer-community");

suite("Extension Integration Test Suite", () => {
  test("Extension should be present", () => {
    const extension = findExtension();
    assert.ok(extension, "Extension should be installed");
  });

  test("Extension should activate", async () => {
    const extension = findExtension();
    assert.ok(extension, "Extension should be installed");

    await extension.activate();
    assert.strictEqual(extension.isActive, true, "Extension should be active");
  });

  test("showPreview command should be registered", async () => {
    const commands = await vscode.commands.getCommands(true);
    assert.ok(
      commands.includes("orgViewerCommunity.showPreview"),
      "orgViewerCommunity.showPreview command should be registered"
    );
  });

  test("showPreviewToSide command should be registered", async () => {
    const commands = await vscode.commands.getCommands(true);
    assert.ok(
      commands.includes("orgViewerCommunity.showPreviewToSide"),
      "orgViewerCommunity.showPreviewToSide command should be registered"
    );
  });
});
