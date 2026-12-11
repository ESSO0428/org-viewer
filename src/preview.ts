import * as vscode from "vscode";
import { parseToHtml } from "./parsers";
import { countTokens } from "./tokenCount";
import { getNonce, getUri } from "./util";
import { getEditorLine, isScrollSyncEnabled, scrollEditorToLine } from "./scrollSync";
import { TEMPLATE_ORG } from "./templateContent";

/** How long editor scroll events are considered caused by the preview. */
const SCROLL_ECHO_MS = 250;

/** Describes a doc file (.org or .md) found in the workspace. */
interface DocFileEntry {
  /** Display name (e.g. "README.org") */
  name: string;
  /** Relative path from workspace root (e.g. "workers/quick_reference.org") */
  path: string;
  /** Classification: "strategic" (root-level), "quickref", or "other" */
  layer: "strategic" | "quickref" | "other";
  /** Parent directory name (e.g. "workers") or "" for root */
  dir: string;
  /** Token count (cl100k estimate) */
  tokens: number;
}

/**
 * Manages webview preview panels for .org documents.
 * Tracks one panel per document URI and supports a "follow" panel
 * that automatically switches to whichever .org file is active.
 */
export class PreviewManager {
  private readonly panels = new Map<string, vscode.WebviewPanel>();
  private readonly extensionUri: vscode.Uri;
  private followPanel: vscode.WebviewPanel | null = null;
  private followKey: string | null = null;

  /** Until when to ignore editors scrolling, because the preview scrolled them. */
  private ignoreEditorScrollUntil = 0;

  constructor(extensionUri: vscode.Uri) {
    this.extensionUri = extensionUri;
  }

  async show(document: vscode.TextDocument, beside: boolean): Promise<void> {
    const key = document.uri.toString();
    const existing = this.panels.get(key);

    if (existing) {
      existing.reveal(beside ? vscode.ViewColumn.Beside : undefined);
      await this.update(existing, document);
      return;
    }

    if (beside && this.followPanel) {
      if (this.followKey) {
        this.panels.delete(this.followKey);
      }
      this.panels.set(key, this.followPanel);
      this.followKey = key;
      await this.update(this.followPanel, document);
      return;
    }

    const column = beside ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active;

    const localRoots = [vscode.Uri.joinPath(this.extensionUri, "media")];
    // Allow loading images from the document's directory and workspace folders
    const docDir = vscode.Uri.joinPath(document.uri, "..");
    localRoots.push(docDir);
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      localRoots.push(folder.uri);
    }

    const panel = vscode.window.createWebviewPanel(
      "docPreview",
      `Preview: ${fileName(document)}`,
      column,
      {
        enableScripts: true,
        localResourceRoots: localRoots,
      }
    );

    this.panels.set(key, panel);

    if (beside) {
      this.followPanel = panel;
      this.followKey = key;
    }

    panel.onDidDispose(() => {
      this.panels.delete(key);
      if (this.followPanel === panel) {
        this.followPanel = null;
        this.followKey = null;
      }
    });

    this.setupMessageHandler(panel);
    await this.update(panel, document);
  }

  async updateIfVisible(document: vscode.TextDocument): Promise<void> {
    const panel = this.panels.get(document.uri.toString());
    if (panel) {
      await this.update(panel, document);
    }
  }

  async followActiveEditor(document: vscode.TextDocument): Promise<void> {
    if (!this.followPanel) return;

    const key = document.uri.toString();
    if (this.followKey === key) return;

    if (this.followKey) {
      this.panels.delete(this.followKey);
    }
    this.panels.set(key, this.followPanel);
    this.followKey = key;

    await this.update(this.followPanel, document);
  }

  /** Scroll a document's preview to where its editor is. */
  followEditorScroll(editor: vscode.TextEditor): void {
    if (Date.now() < this.ignoreEditorScrollUntil || !isScrollSyncEnabled()) return;

    const panel = this.panels.get(editor.document.uri.toString());
    panel?.webview.postMessage({
      command: "scrollToLine",
      docUri: editor.document.uri.toString(),
      line: getEditorLine(editor),
    });
  }

  /** Scroll a document's editors to where its preview is. */
  private followPreviewScroll(docUri: string, line: number): void {
    if (!isScrollSyncEnabled()) return;

    this.ignoreEditorScrollUntil = Date.now() + SCROLL_ECHO_MS;
    for (const editor of editorsFor(docUri)) {
      scrollEditorToLine(editor, line);
    }
  }

  private setupMessageHandler(panel: vscode.WebviewPanel): void {
    panel.webview.onDidReceiveMessage(async (message) => {
      if (message.command === "openFile" && message.path) {
        await this.openReferencedFile(message.path);
      } else if (message.command === "scanDocFiles") {
        const files = await this.discoverDocFiles();
        panel.webview.postMessage({ command: "docFileMap", files });
      } else if (message.command === "getTemplate") {
        const html = await parseToHtml(TEMPLATE_ORG, "org");
        panel.webview.postMessage({
          command: "templateData",
          html,
          raw: TEMPLATE_ORG,
        });
      } else if (message.command === "openExternal" && message.url) {
        await vscode.env.openExternal(vscode.Uri.parse(message.url));
      } else if (message.command === "ready") {
        editorsFor(message.docUri).forEach((editor) => this.followEditorScroll(editor));
      } else if (message.command === "previewScrolled") {
        this.followPreviewScroll(message.docUri, message.line);
      } else if (message.command === "copyToClipboard") {
        await vscode.env.clipboard.writeText(message.text);
        panel.webview.postMessage({ command: "clipboardCopied" });
      }
    });
  }

  private async openReferencedFile(refPath: string): Promise<void> {
    const workspaceFolders = vscode.workspace.workspaceFolders;
    if (!workspaceFolders) return;

    for (const folder of workspaceFolders) {
      const uri = vscode.Uri.joinPath(folder.uri, refPath);
      try {
        await vscode.workspace.fs.stat(uri);
        const doc = await vscode.workspace.openTextDocument(uri);
        await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
        return;
      } catch {
        // File not found in this folder, try next
      }
    }

    const results = await vscode.workspace.findFiles(
      `**/${refPath}`,
      "**/node_modules/**",
      1
    );
    if (results.length > 0) {
      const doc = await vscode.workspace.openTextDocument(results[0]);
      await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
    }
  }

  private async discoverDocFiles(): Promise<DocFileEntry[]> {
    const results = await vscode.workspace.findFiles(
      "**/*.org",
      "{**/node_modules/**,**/.vscode-test/**,**/dist/**,**/out/**}",
      200
    );

    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri;
    if (!workspaceRoot) return [];

    const decoder = new TextDecoder("utf-8");

    const entries: DocFileEntry[] = await Promise.all(
      results.map(async (uri) => {
        const relPath = vscode.workspace.asRelativePath(uri, false);
        const parts = relPath.split("/");
        const name = parts[parts.length - 1];
        const dir = parts.length > 1 ? parts.slice(0, -1).join("/") : "";

        let layer: DocFileEntry["layer"] = "other";

        if (name === "quick_reference.org") {
          layer = "quickref";
        } else if (
          parts.length === 1 ||
          (parts.length === 2 && /^[A-Z][A-Z_]*\.org$/.test(name))
        ) {
          layer = "strategic";
        }

        let tokens = 0;
        try {
          const raw = await vscode.workspace.fs.readFile(uri);
          tokens = countTokens(decoder.decode(raw));
        } catch {
          // File unreadable — leave tokens as 0
        }

        return { name, path: relPath, layer, dir, tokens };
      })
    );

    // Sort: strategic first, then quickrefs by dir, then other
    entries.sort((a, b) => {
      const layerOrder = { strategic: 0, quickref: 1, other: 2 };
      const ld = layerOrder[a.layer] - layerOrder[b.layer];
      if (ld !== 0) return ld;
      return a.path.localeCompare(b.path);
    });

    return entries;
  }

  private async update(
    panel: vscode.WebviewPanel,
    document: vscode.TextDocument
  ): Promise<void> {
    const rawText = document.getText();
    let html = await parseToHtml(rawText, document.languageId);
    html = rewriteImageSrcs(html, panel.webview, document.uri);
    const tokens = countTokens(rawText);
    const docUri = document.uri.toString();
    const currentFile = vscode.workspace.asRelativePath(document.uri, false);
    panel.title = `Preview: ${fileName(document)}`;
    panel.webview.html = buildWebviewHtml(
      panel.webview, this.extensionUri, html, tokens, document.lineCount, docUri, currentFile
    );
  }
}

function buildWebviewHtml(
  webview: vscode.Webview,
  extensionUri: vscode.Uri,
  bodyHtml: string,
  tokenCount: number,
  lineCount: number,
  docUri: string,
  currentFile: string
): string {
  const cssUri = getUri(webview, extensionUri, ["media", "preview.css"]);
  const jsUri = getUri(webview, extensionUri, ["media", "preview.js"]);
  const nonce = getNonce();

  return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta
    http-equiv="Content-Security-Policy"
    content="default-src 'none'; img-src ${webview.cspSource}; style-src ${webview.cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}';"
  />
  <link rel="stylesheet" href="${cssUri}" />
  <title>Doc Preview</title>
</head>
<body>
  <article class="doc-preview"
    data-token-count="${tokenCount}"
    data-line-count="${lineCount}"
    data-doc-uri="${escapeAttr(docUri)}"
    data-current-file="${escapeAttr(currentFile)}">
    ${bodyHtml}
  </article>
  <script nonce="${nonce}" src="${jsUri}"></script>
</body>
</html>`;
}

function editorsFor(docUri: string): vscode.TextEditor[] {
  return vscode.window.visibleTextEditors.filter(
    (editor) => editor.document.uri.toString() === docUri
  );
}

function fileName(doc: vscode.TextDocument): string {
  const parts = doc.uri.path.split("/");
  return parts[parts.length - 1];
}

function escapeAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

/**
 * Rewrite <img src="..."> in the generated HTML so that relative paths
 * are converted to webview-safe URIs (vscode-webview-resource:).
 */
function rewriteImageSrcs(
  html: string,
  webview: vscode.Webview,
  documentUri: vscode.Uri
): string {
  const docDir = vscode.Uri.joinPath(documentUri, "..");
  return html.replace(
    /(<img\b[^>]*?\bsrc=["'])([^"']+)(["'])/gi,
    (_match, prefix, src, suffix) => {
      // Skip data URIs and already-absolute webview URIs
      if (src.startsWith("data:") || src.startsWith("https:") || src.startsWith("http:")) {
        return `${prefix}${src}${suffix}`;
      }
      const imgUri = vscode.Uri.joinPath(docDir, src);
      const webviewUri = webview.asWebviewUri(imgUri);
      return `${prefix}${webviewUri}${suffix}`;
    }
  );
}
