import * as vscode from "vscode";
import { getFormat, parseToHtml } from "./parsers";
import { countTokens } from "./tokenCount";
import { getNonce, getUri } from "./util";
import { findLinkedFile, parseLink } from "./links";
import { getEditorLine, isScrollSyncEnabled, scrollEditorToLine } from "./scrollSync";

/** How long editor scroll events are considered caused by the preview. */
const SCROLL_ECHO_MS = 250;

/** Describes a doc file (.org or .md) found in the workspace. */
interface DocFileEntry {
  /** Display name (e.g. "README.org") */
  name: string;
  /** Relative path from workspace root (e.g. "workers/quick_reference.org") */
  path: string;
  /** Classification: "strategic" (root-level), "strategic-1b" (sub-project), "quickref", or "other" */
  layer: "strategic" | "strategic-1b" | "quickref" | "other";
  /** Parent directory name (e.g. "workers") or "" for root */
  dir: string;
  /** Token count (cl100k estimate) */
  tokens: number;
}

/**
 * Manages webview preview panels for .org documents.
 * Tracks which document each panel shows and supports a "follow" panel
 * that automatically switches to whichever .org file is active.
 */
export class PreviewManager {
  /** Every open panel, with the URI of the document it currently shows. */
  private readonly panels = new Map<vscode.WebviewPanel, string>();
  private readonly initialized = new Set<vscode.WebviewPanel>();
  /** Panels whose content was updated since their page was loaded. */
  private readonly outdated = new Set<vscode.WebviewPanel>();
  /** Headings to scroll to once the panel's page has loaded, or "" for the top. */
  private readonly pendingFragments = new Map<vscode.WebviewPanel, string>();
  private readonly extensionUri: vscode.Uri;
  private followPanel: vscode.WebviewPanel | null = null;

  /** Until when to ignore editors scrolling, because the preview scrolled them. */
  private ignoreEditorScrollUntil = 0;

  constructor(extensionUri: vscode.Uri) {
    this.extensionUri = extensionUri;
  }

  async show(document: vscode.TextDocument, beside: boolean): Promise<void> {
    const key = document.uri.toString();
    const existing =
      this.panelsFor(key)[0] ?? (beside ? this.followPanel : null);

    if (existing) {
      existing.reveal();
      await this.showIn(existing, document);
      return;
    }

    const column = beside ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active;

    const panel = vscode.window.createWebviewPanel(
      "docPreview",
      `Preview: ${fileName(document)}`,
      column
    );

    if (beside) {
      this.followPanel = panel;
    }

    panel.onDidDispose(() => {
      this.panels.delete(panel);
      this.initialized.delete(panel);
      this.outdated.delete(panel);
      this.pendingFragments.delete(panel);
      if (this.followPanel === panel) {
        this.followPanel = null;
      }
    });

    this.setupMessageHandler(panel);
    await this.showIn(panel, document);
  }

  /** Show a document in a panel, whatever it showed before. */
  private async showIn(panel: vscode.WebviewPanel, document: vscode.TextDocument): Promise<void> {
    const key = document.uri.toString();
    if (this.panels.get(panel) !== key) {
      this.panels.set(panel, key);
      // Force full HTML reload when switching files (different document)
      this.initialized.delete(panel);
      panel.webview.options = {
        enableScripts: true,
        // Allow loading images from the document's directory and workspace folders
        localResourceRoots: [
          vscode.Uri.joinPath(this.extensionUri, "media"),
          vscode.Uri.joinPath(document.uri, ".."),
          ...(vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri),
        ],
      };
    }
    await this.update(panel, document);
  }

  async updateIfVisible(document: vscode.TextDocument): Promise<void> {
    for (const panel of this.panelsFor(document.uri.toString())) {
      await this.update(panel, document);
    }
  }

  async followActiveEditor(document: vscode.TextDocument): Promise<void> {
    if (!this.followPanel) return;

    const key = document.uri.toString();
    if (this.panels.get(this.followPanel) === key) return;

    await this.showIn(this.followPanel, document);
  }

  /** Scroll a document's preview to where its editor is. */
  followEditorScroll(editor: vscode.TextEditor): void {
    if (Date.now() < this.ignoreEditorScrollUntil || !isScrollSyncEnabled()) return;

    const docUri = editor.document.uri.toString();
    for (const panel of this.panelsFor(docUri)) {
      panel.webview.postMessage({
        command: "scrollToLine",
        docUri,
        line: getEditorLine(editor),
      });
    }
  }

  /** Scroll a document's editors to where its preview is. */
  private followPreviewScroll(docUri: string, line: number): void {
    if (!isScrollSyncEnabled()) return;

    this.ignoreEditorScrollUntil = Date.now() + SCROLL_ECHO_MS;
    for (const editor of editorsFor(docUri)) {
      scrollEditorToLine(editor, line);
    }
  }

  private panelsFor(key: string): vscode.WebviewPanel[] {
    return [...this.panels.keys()].filter((panel) => this.panels.get(panel) === key);
  }

  private setupMessageHandler(panel: vscode.WebviewPanel): void {
    panel.webview.onDidReceiveMessage(async (message) => {
      if (message.command === "openFile" && message.path) {
        await this.openReferencedFile(message.path);
      } else if (message.command === "openLink" && message.href) {
        await this.openLink(panel, message.href);
      } else if (message.command === "swapWithEditor") {
        await this.swapWithEditor(panel);
      } else if (message.command === "scanDocFiles") {
        const files = await this.discoverDocFiles();
        panel.webview.postMessage({ command: "docFileMap", files });
      } else if (message.command === "getTemplateList") {
        const templates = await this.discoverTemplates();
        panel.webview.postMessage({ command: "templateList", templates });
      } else if (message.command === "getTemplate" && message.id) {
        const result = await this.loadTemplate(message.id as string);
        if (result) {
          panel.webview.postMessage({
            command: "templateData",
            id: message.id,
            html: result.html,
            raw: result.raw,
          });
        }
      } else if (message.command === "openExternal" && message.url) {
        await vscode.env.openExternal(vscode.Uri.parse(message.url));
      } else if (message.command === "ready") {
        await this.refreshIfOutdated(panel);
        editorsFor(message.docUri).forEach((editor) => this.followEditorScroll(editor));
        const fragment = this.pendingFragments.get(panel);
        // The page of the previous document may still be loading
        if (fragment !== undefined && message.docUri === this.panels.get(panel)) {
          this.pendingFragments.delete(panel);
          this.scrollToFragment(panel, fragment);
        }
      } else if (message.command === "previewScrolled") {
        this.followPreviewScroll(message.docUri, message.line);
      } else if (message.command === "copyToClipboard") {
        await vscode.env.clipboard.writeText(message.text);
        panel.webview.postMessage({ command: "clipboardCopied" });
      }
    });
  }

  /** Open a file linked from the document in a panel. */
  private async openLink(panel: vscode.WebviewPanel, href: string): Promise<void> {
    const key = this.panels.get(panel);
    if (!key) return;

    const current = vscode.Uri.parse(key);
    const { path, fragment, line } = parseLink(href);
    const uri = path ? await findLinkedFile(path, current) : current;
    if (!uri) {
      vscode.window.showWarningMessage(`File not found: ${path}`);
      return;
    }

    if (uri.toString() === key) {
      if (fragment) this.scrollToFragment(panel, fragment);
      else if (line) this.followPreviewScroll(key, line - 1);
      return;
    }

    let document: vscode.TextDocument;
    try {
      document = await vscode.workspace.openTextDocument(uri);
    } catch {
      // Not a text file
      await vscode.commands.executeCommand("vscode.open", uri);
      return;
    }

    const canPreview = getFormat(document) !== null;
    if (canPreview && fragment) this.pendingFragments.set(panel, fragment);
    else this.pendingFragments.delete(panel);

    // A preview to the side follows its editor. Others are navigated themselves.
    if (canPreview && panel !== this.followPanel) {
      // VS Code would keep the scroll position of the previous document
      if (!fragment) this.pendingFragments.set(panel, "");
      await this.showIn(panel, document);
      return;
    }

    const position = new vscode.Position(Math.max(0, (line ?? 1) - 1), 0);
    await vscode.window.showTextDocument(document, {
      viewColumn: editorsFor(key)[0]?.viewColumn ?? vscode.ViewColumn.One,
      selection: line ? new vscode.Range(position, position) : undefined,
    });
    if (canPreview) await this.showIn(panel, document);
  }

  /** Exchange the positions of a preview and its document's editor. */
  private async swapWithEditor(panel: vscode.WebviewPanel): Promise<void> {
    const key = this.panels.get(panel);
    const panelColumn = panel.viewColumn;

    const tabs = vscode.window.tabGroups.all
      .filter((group) => group.viewColumn !== panelColumn)
      .flatMap((group) => group.tabs)
      .filter(({ input }) => input instanceof vscode.TabInputText && input.uri.toString() === key);
    const tab = tabs.find(({ isActive }) => isActive) ?? tabs[0];
    if (!key || !panelColumn || !tab) {
      vscode.window.showInformationMessage("Open the file beside its preview to swap them.");
      return;
    }

    const tabColumn = tab.group.viewColumn;
    const oldEditor = editorsFor(key).find(({ viewColumn }) => viewColumn === tabColumn);
    const line = oldEditor && getEditorLine(oldEditor);

    // Add both to their new groups before removing the old editor, because
    // groups that become empty are closed
    const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(key));
    const newEditor = await vscode.window.showTextDocument(document, {
      viewColumn: panelColumn,
      preserveFocus: true,
      preview: false, // Could replace the panel if it is in a preview tab
      selection: oldEditor?.selection,
    });
    if (line !== undefined) scrollEditorToLine(newEditor, line);
    panel.reveal(tabColumn);
    await vscode.window.tabGroups.close(tab);
    // Moving a panel puts it in a preview tab, which the next opened file replaces
    if (panel.active) await vscode.commands.executeCommand("workbench.action.keepEditor");
  }

  private scrollToFragment(panel: vscode.WebviewPanel, fragment: string): void {
    this.ignoreEditorScrollUntil = Date.now() + SCROLL_ECHO_MS;
    panel.webview.postMessage({ command: "scrollToFragment", fragment });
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
        } else if (/^[A-Z][A-Z_]*\.org$/.test(name)) {
          layer = parts.length <= 2 ? "strategic" : "strategic-1b";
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
      const layerOrder = { strategic: 0, "strategic-1b": 1, quickref: 2, other: 3 };
      const ld = layerOrder[a.layer] - layerOrder[b.layer];
      if (ld !== 0) return ld;
      return a.path.localeCompare(b.path);
    });

    return entries;
  }

  private async discoverTemplates(): Promise<{ id: string; title: string }[]> {
    const templatesDir = vscode.Uri.joinPath(this.extensionUri, "media", "templates");
    const decoder = new TextDecoder("utf-8");
    try {
      const entries = await vscode.workspace.fs.readDirectory(templatesDir);
      const templates: { id: string; title: string }[] = [];
      for (const [name, type] of entries) {
        if (type === vscode.FileType.File && name.endsWith(".org")) {
          const uri = vscode.Uri.joinPath(templatesDir, name);
          const raw = decoder.decode(await vscode.workspace.fs.readFile(uri));
          // Extract #+TITLE from the org file
          const titleMatch = raw.match(/^#\+TITLE:\s*(.+)$/m);
          const title = titleMatch ? titleMatch[1].trim() : name.replace(/\.org$/, "");
          templates.push({ id: name, title });
        }
      }
      templates.sort((a, b) => a.title.localeCompare(b.title));
      return templates;
    } catch {
      return [];
    }
  }

  private async loadTemplate(id: string): Promise<{ html: string; raw: string } | null> {
    const uri = vscode.Uri.joinPath(this.extensionUri, "media", "templates", id);
    const decoder = new TextDecoder("utf-8");
    try {
      const raw = decoder.decode(await vscode.workspace.fs.readFile(uri));
      const html = await parseToHtml(raw, "org");
      return { html, raw };
    } catch {
      return null;
    }
  }

  /**
   * VS Code discards a panel's page while it's behind another tab, and then
   * loads its original HTML again.
   */
  private async refreshIfOutdated(panel: vscode.WebviewPanel): Promise<void> {
    if (!this.outdated.has(panel)) return;

    const key = this.panels.get(panel);
    const document = vscode.workspace.textDocuments.find((doc) => doc.uri.toString() === key);
    if (document) await this.update(panel, document);
  }

  private async update(
    panel: vscode.WebviewPanel,
    document: vscode.TextDocument
  ): Promise<void> {
    const format = getFormat(document);
    if (!format) return;

    const rawText = document.getText();
    let html = await parseToHtml(rawText, format);
    // The panel may have been closed or switched to another file while parsing
    if (this.panels.get(panel) !== document.uri.toString()) return;

    html = rewriteImageSrcs(html, panel.webview, document.uri);
    const tokens = countTokens(rawText);
    const docUri = document.uri.toString();
    const currentFile = vscode.workspace.asRelativePath(document.uri, false);
    panel.title = `Preview: ${fileName(document)}`;

    if (!this.initialized.has(panel)) {
      // First render: set full HTML (creates the page shell)
      this.initialized.add(panel);
      this.outdated.delete(panel);
      panel.webview.html = buildWebviewHtml(
        panel.webview, this.extensionUri, html, tokens, document.lineCount, docUri, currentFile
      );
    } else {
      // Subsequent renders: send just the new content via messaging
      // so the webview can swap it in without a full page reload
      this.outdated.add(panel);
      panel.webview.postMessage({
        command: "contentUpdate",
        html,
        tokens,
        lineCount: document.lineCount,
        docUri,
        currentFile,
      });
    }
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
  const katexCssUri = getUri(webview, extensionUri, ["media", "katex", "katex.min.css"]);
  const jsUri = getUri(webview, extensionUri, ["media", "preview.js"]);
  const mermaidUri = getUri(webview, extensionUri, ["media", "mermaid.min.js"]);
  const nonce = getNonce();

  return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta
    http-equiv="Content-Security-Policy"
    content="default-src 'none'; img-src ${webview.cspSource}; font-src ${webview.cspSource}; style-src ${webview.cspSource} 'nonce-${nonce}' 'unsafe-inline'; script-src 'nonce-${nonce}';"
  />
  <link rel="stylesheet" href="${katexCssUri}" />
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
  <script nonce="${nonce}" src="${mermaidUri}"></script>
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
