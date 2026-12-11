import * as vscode from "vscode";
import { PreviewManager } from "./preview";
import { SUPPORTED_LANGUAGES } from "./parsers";

const UPDATE_DEBOUNCE_MS = 300;

function isSupported(doc: vscode.TextDocument): boolean {
  return SUPPORTED_LANGUAGES.has(doc.languageId);
}

/**
 * Preview the given document, or the active one. The editor title button passes
 * the URI of its own tab, which isn't necessarily the active editor.
 */
async function showPreview(
  previews: PreviewManager,
  uri: vscode.Uri | undefined,
  beside: boolean
): Promise<void> {
  const document =
    uri instanceof vscode.Uri
      ? await vscode.workspace.openTextDocument(uri)
      : vscode.window.activeTextEditor?.document;
  if (document && isSupported(document)) {
    await previews.show(document, beside);
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const previews = new PreviewManager(context.extensionUri);

  context.subscriptions.push(
    vscode.commands.registerCommand("orgViewerCommunity.showPreview", (uri?: vscode.Uri) =>
      showPreview(previews, uri, false)
    )
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("orgViewerCommunity.showPreviewToSide", (uri?: vscode.Uri) =>
      showPreview(previews, uri, true)
    )
  );

  // Debounced live-update on document edits
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  context.subscriptions.push(
    vscode.workspace.onDidChangeTextDocument((event) => {
      if (isSupported(event.document)) {
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
          previews.updateIfVisible(event.document);
        }, UPDATE_DEBOUNCE_MS);
      }
    })
  );

  // Follow active editor to new .org / .md files
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      if (editor && isSupported(editor.document)) {
        previews.followActiveEditor(editor.document);
      }
    })
  );

  // Scroll previews along with their editors
  context.subscriptions.push(
    vscode.window.onDidChangeTextEditorVisibleRanges(({ textEditor }) => {
      if (isSupported(textEditor.document)) {
        previews.followEditorScroll(textEditor);
      }
    })
  );

  context.subscriptions.push({ dispose: () => clearTimeout(debounceTimer) });
}

export function deactivate(): void {
  // Nothing to clean up — panel disposal is handled by VS Code
}
