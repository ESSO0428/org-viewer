/**
 * Webview-side script for the Org Preview panel.
 * Runs in the browser context (VS Code webview iframe).
 *
 * Features:
 * 1. Syntax highlighting for code blocks (highlight.js)
 * 2. Collapsible sections with toggle chevrons
 * 3. Stacked sticky headings (sub-headings sit below parent headings)
 * 4. Table of contents sidebar with scroll spy + token count
 * 5. File reference detection and styling
 * 6. Clickable .org file references (opens in editor)
 * 7. Doc Map toggle — workspace .org file tree view
 * 8. Heading flash animation on TOC/anchor navigation
 * 9. Template tab — documentation philosophy with copy-to-clipboard
 * 10. Scroll sync with the editor
 */

import hljs from "highlight.js/lib/common";
import { lineToY, referenceOffset, scrollToReference, yToLine } from "./scrollMath";
import type { LineAnchor } from "./scrollMath";

// VS Code webview API for messaging back to the extension host
declare function acquireVsCodeApi(): {
  postMessage(msg: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
};
const vscode = acquireVsCodeApi();

interface WebviewState {
  tocCollapsed?: boolean;
}

document.addEventListener("DOMContentLoaded", () => {
  highlightCode();
  buildSections();
  setStickyOffsets();
  linkifyFileReferences();
  buildToc();
  buildViewToggle();
  setupScrollSpy();
  setupMessageListener();
  setupAnchorLinks();
  restoreTocState();
  setupScrollSync();
});

// ─── 1. Code Syntax Highlighting ─────────────────────────────────

function highlightCode(): void {
  document.querySelectorAll("pre code[class*='language-']").forEach((el) => {
    hljs.highlightElement(el as HTMLElement);
  });
}

// ─── 2. Collapsible Section Hierarchy ────────────────────────────

interface StackEntry {
  level: number;
  body: HTMLElement;
}

function headingLevel(el: Element): number {
  const m = el.tagName.match(/^H([1-6])$/);
  return m ? parseInt(m[1], 10) : 0;
}

function buildSections(): void {
  const article = document.querySelector(".doc-preview");
  if (!article) return;

  const children = Array.from(article.children);
  const fragment = document.createDocumentFragment();
  const stack: StackEntry[] = [];

  for (const child of children) {
    const level = headingLevel(child);

    if (level > 0) {
      while (stack.length > 0 && stack[stack.length - 1].level >= level) {
        stack.pop();
      }

      const section = document.createElement("div");
      section.className = `doc-section org-level-${level}`;

      const toggle = document.createElement("span");
      toggle.className = "section-toggle";
      toggle.textContent = "\u25BC";
      child.insertBefore(toggle, child.firstChild);

      child.classList.add("section-heading");
      child.addEventListener("click", (e) => {
        if ((e.target as HTMLElement).closest("a")) return;
        if ((e.target as HTMLElement).closest(".file-ref")) return;

        const body = section.querySelector(
          ":scope > .section-body"
        ) as HTMLElement | null;
        if (body) {
          const collapsed = body.classList.toggle("collapsed");
          toggle.textContent = collapsed ? "\u25B6" : "\u25BC";
          section.classList.toggle("is-collapsed", collapsed);
        }
      });

      section.appendChild(child);

      const body = document.createElement("div");
      body.className = "section-body";
      section.appendChild(body);

      if (stack.length > 0) {
        stack[stack.length - 1].body.appendChild(section);
      } else {
        fragment.appendChild(section);
      }

      stack.push({ level, body });
    } else {
      if (stack.length > 0) {
        stack[stack.length - 1].body.appendChild(child);
      } else {
        fragment.appendChild(child);
      }
    }
  }

  article.innerHTML = "";
  article.appendChild(fragment);
}

// ─── 3. Stacked Sticky Offsets ───────────────────────────────────

function setStickyOffsets(): void {
  const headings = document.querySelectorAll<HTMLElement>(".section-heading");

  headings.forEach((heading, index) => {
    heading.setAttribute("data-toc-id", String(index));

    let top = 0;
    let ancestor: Element | null =
      heading.closest(".doc-section")?.parentElement?.closest(".doc-section") ??
      null;

    while (ancestor) {
      const parentHeading = ancestor.querySelector(
        ":scope > .section-heading"
      ) as HTMLElement | null;
      if (parentHeading) {
        top += parentHeading.offsetHeight;
      }
      ancestor =
        ancestor.parentElement?.closest(".doc-section") ?? null;
    }

    heading.style.top = `${top}px`;
  });
}

// ─── 4. File Reference Detection & Styling ───────────────────────

const FILE_TYPE_MAP: Record<string, string> = {};
["org", "md"].forEach((e) => (FILE_TYPE_MAP[e] = "org"));
["mdx", "rst", "txt"].forEach((e) => (FILE_TYPE_MAP[e] = "doc"));
["py", "js", "ts", "tsx", "jsx", "rs", "go", "java", "c", "cpp", "h", "rb",
 "php", "swift", "kt", "cs", "sh", "bash", "zsh", "lua", "r", "pl", "ex",
 "exs", "hs", "ml", "scala", "clj"].forEach((e) => (FILE_TYPE_MAP[e] = "code"));
["json", "yaml", "yml", "toml", "xml", "html", "css", "scss", "less", "ini",
 "cfg", "conf", "env", "sql"].forEach((e) => (FILE_TYPE_MAP[e] = "config"));

const FILE_REF_PATTERN =
  /(?:(?:[\w.*-]+\/)*[\w.*-]+\.(?:org|md|mdx|py|js|ts|tsx|jsx|rs|go|java|c|cpp|h|rb|php|swift|kt|cs|sh|bash|zsh|lua|r|pl|ex|exs|hs|ml|scala|clj|json|yaml|yml|toml|xml|html|css|scss|less|ini|cfg|conf|env|sql|rst|txt)(?::\d+)?)/g;

function linkifyFileReferences(): void {
  const article = document.querySelector(".doc-preview");
  if (!article) return;

  const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];

  let node: Text | null;
  while ((node = walker.nextNode() as Text | null)) {
    const parent = node.parentElement;
    if (parent && (
      parent.closest("pre") ||
      parent.closest("code") ||
      parent.closest("a") ||
      parent.closest(".file-ref")
    )) continue;

    if (FILE_REF_PATTERN.test(node.textContent || "")) {
      textNodes.push(node);
    }
    FILE_REF_PATTERN.lastIndex = 0;
  }

  for (const textNode of textNodes) {
    replaceFileRefs(textNode);
  }
}

function replaceFileRefs(textNode: Text): void {
  const text = textNode.textContent || "";
  const fragment = document.createDocumentFragment();
  let lastIndex = 0;

  FILE_REF_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = FILE_REF_PATTERN.exec(text)) !== null) {
    if (match.index > lastIndex) {
      fragment.appendChild(
        document.createTextNode(text.slice(lastIndex, match.index))
      );
    }

    const ref = match[0];
    const ext = ref.replace(/:\d+$/, "").split(".").pop() || "";
    const fileType = FILE_TYPE_MAP[ext] || "generic";

    if (fileType === "org") {
      const link = document.createElement("a");
      link.className = `file-ref file-ref-${fileType}`;
      link.textContent = ref;
      link.title = `Open ${ref}`;
      link.href = "#";
      link.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        vscode.postMessage({ command: "openFile", path: ref });
      });
      fragment.appendChild(link);
    } else {
      const span = document.createElement("span");
      span.className = `file-ref file-ref-${fileType}`;
      span.textContent = ref;
      fragment.appendChild(span);
    }

    lastIndex = match.index + ref.length;
  }

  if (lastIndex < text.length) {
    fragment.appendChild(document.createTextNode(text.slice(lastIndex)));
  }

  if (lastIndex > 0) {
    textNode.parentNode?.replaceChild(fragment, textNode);
  }
}

// ─── 5. Table of Contents Sidebar ────────────────────────────────

function buildToc(): void {
  const headings = document.querySelectorAll<HTMLElement>(".section-heading");
  if (headings.length === 0) return;

  const nav = document.createElement("nav");
  nav.className = "doc-toc";

  const header = document.createElement("div");
  header.className = "toc-header";

  const headerTitle = document.createElement("span");
  headerTitle.textContent = "Contents";
  header.appendChild(headerTitle);

  const article = document.querySelector(".doc-preview") as HTMLElement | null;
  const tokenCount = article?.dataset.tokenCount;
  if (tokenCount && tokenCount !== "0") {
    const badge = document.createElement("span");
    badge.className = "toc-token-count";
    badge.textContent = formatTokenCount(parseInt(tokenCount, 10)) + " tokens";
    badge.title = `${parseInt(tokenCount, 10).toLocaleString()} tokens (cl100k estimate)`;
    header.appendChild(badge);
  }

  const collapseBtn = document.createElement("span");
  collapseBtn.className = "toc-collapse-btn";
  collapseBtn.textContent = "\u00AB"; // «
  collapseBtn.title = "Collapse sidebar";
  collapseBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const collapsed = nav.classList.toggle("toc-collapsed");
    document.body.classList.toggle("toc-collapsed", collapsed);
    collapseBtn.textContent = collapsed ? "\u00BB" : "\u00AB"; // » or «
    collapseBtn.title = collapsed ? "Expand sidebar" : "Collapse sidebar";
    // Persist collapse state across file switches
    const state = (vscode.getState() as WebviewState) || {};
    state.tocCollapsed = collapsed;
    vscode.setState(state);
  });
  header.appendChild(collapseBtn);

  nav.appendChild(header);

  const list = document.createElement("div");
  list.className = "toc-items";

  headings.forEach((heading) => {
    const id = heading.getAttribute("data-toc-id") || "";
    const level = headingLevel(heading);

    const clone = heading.cloneNode(true) as HTMLElement;
    const toggleEl = clone.querySelector(".section-toggle");
    if (toggleEl) toggleEl.remove();
    const text = clone.textContent?.trim() || "";

    const item = document.createElement("a");
    item.className = `toc-item toc-level-${level}`;
    item.setAttribute("data-toc-id", id);
    item.textContent = text;
    item.title = text;
    item.addEventListener("click", (e) => {
      e.preventDefault();
      scrollToHeading(heading);
    });

    list.appendChild(item);
  });

  nav.appendChild(list);

  // Drag handle for resizing the TOC width (non-persistent)
  const resizeHandle = document.createElement("div");
  resizeHandle.className = "toc-resize-handle";
  nav.appendChild(resizeHandle);

  let resizing = false;
  resizeHandle.addEventListener("mousedown", (e) => {
    if (nav.classList.contains("toc-collapsed")) return;
    e.preventDefault();
    resizing = true;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
  });
  document.addEventListener("mousemove", (e) => {
    if (!resizing) return;
    const newWidth = Math.max(140, Math.min(e.clientX, 480));
    nav.style.width = `${newWidth}px`;
    document.body.style.marginLeft = `${newWidth + 16}px`;
  });
  document.addEventListener("mouseup", () => {
    if (!resizing) return;
    resizing = false;
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
  });

  document.body.insertBefore(nav, document.body.firstChild);
  document.body.classList.add("has-toc");
}

function formatTokenCount(count: number): string {
  if (count >= 1000) {
    return `${(count / 1000).toFixed(1)}k`;
  }
  return String(count);
}

// ─── 6. View Toggle (Preview / Doc Map / Template) ──────────────

let docMapLoaded = false;
let templateLoaded = false;
let templateRawOrg = "";

function buildViewToggle(): void {
  const article = document.querySelector(".doc-preview");
  if (!article) return;

  const bar = document.createElement("div");
  bar.className = "view-toggle-bar";

  const previewBtn = document.createElement("button");
  previewBtn.className = "view-toggle-btn active";
  previewBtn.textContent = "Preview";
  previewBtn.setAttribute("data-view", "preview");

  const mapBtn = document.createElement("button");
  mapBtn.className = "view-toggle-btn";
  mapBtn.textContent = "Doc Map";
  mapBtn.setAttribute("data-view", "docmap");

  const templateBtn = document.createElement("button");
  templateBtn.className = "view-toggle-btn";
  templateBtn.textContent = "Template";
  templateBtn.setAttribute("data-view", "template");

  const feedbackBtn = document.createElement("button");
  feedbackBtn.className = "view-toggle-btn";
  feedbackBtn.textContent = "Feedback";
  feedbackBtn.setAttribute("data-view", "feedback");

  bar.appendChild(previewBtn);
  bar.appendChild(mapBtn);
  bar.appendChild(templateBtn);
  bar.appendChild(feedbackBtn);

  // Insert before the article
  article.parentElement?.insertBefore(bar, article);

  // Create the doc map container (hidden initially)
  const mapContainer = document.createElement("div");
  mapContainer.className = "doc-map-container";
  mapContainer.style.display = "none";
  mapContainer.innerHTML = `<div class="doc-map-loading">Scanning workspace for .org files...</div>`;
  article.parentElement?.insertBefore(mapContainer, article.nextSibling);

  // Create the template container (hidden initially)
  const templateContainer = document.createElement("div");
  templateContainer.className = "template-container";
  templateContainer.style.display = "none";
  templateContainer.innerHTML = `<div class="doc-map-loading">Loading template...</div>`;
  mapContainer.parentElement?.insertBefore(templateContainer, mapContainer.nextSibling);

  // Create the feedback container (hidden initially)
  const feedbackContainer = document.createElement("div");
  feedbackContainer.className = "feedback-container";
  feedbackContainer.style.display = "none";
  feedbackContainer.innerHTML = buildFeedbackPage();
  templateContainer.parentElement?.insertBefore(feedbackContainer, templateContainer.nextSibling);

  // Attach click handlers for feedback links (they open in browser)
  feedbackContainer.querySelectorAll<HTMLElement>("[data-external-url]").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.preventDefault();
      const url = el.dataset.externalUrl;
      if (url) {
        vscode.postMessage({ command: "openExternal", url });
      }
    });
  });

  const allBtns = [previewBtn, mapBtn, templateBtn, feedbackBtn];

  function activateTab(activeBtn: HTMLButtonElement) {
    for (const btn of allBtns) btn.classList.remove("active");
    activeBtn.classList.add("active");
    (article as HTMLElement).style.display = "none";
    mapContainer.style.display = "none";
    templateContainer.style.display = "none";
    feedbackContainer.style.display = "none";
  }

  previewBtn.addEventListener("click", () => {
    activateTab(previewBtn);
    (article as HTMLElement).style.display = "";
  });

  mapBtn.addEventListener("click", () => {
    activateTab(mapBtn);
    mapContainer.style.display = "";

    if (!docMapLoaded) {
      docMapLoaded = true;
      vscode.postMessage({ command: "scanDocFiles" });
    }
  });

  templateBtn.addEventListener("click", () => {
    activateTab(templateBtn);
    templateContainer.style.display = "";

    if (!templateLoaded) {
      templateLoaded = true;
      vscode.postMessage({ command: "getTemplate" });
    }
  });

  feedbackBtn.addEventListener("click", () => {
    activateTab(feedbackBtn);
    feedbackContainer.style.display = "";
  });
}

function buildFeedbackPage(): string {
  const repoBase = "https://github.com/Joh4nn3s-00/org-viewer";
  let html = `<div class="feedback-page">`;

  html += `<h2 class="feedback-title">Hi, thanks for using Org Viewer</h2>`;

  html += `<div class="feedback-note">`;
  html += `<p>I'm <strong>Johannes</strong>, a solo developer. I originally built this extension `;
  html += `for a pretty niche use case — writing structured <code>.org</code> documentation that `;
  html += `AI coding agents can read and navigate.</p>`;
  html += `<p>That said, the Org Mode ecosystem is broad. Some people use <code>.org</code> files `;
  html += `for note-taking, academic writing, math, project management, literate programming, `;
  html += `and all sorts of things I probably haven't thought of.</p>`;
  html += `<p>If you're using this extension in a way I didn't anticipate, I'd love to hear about it. `;
  html += `Your feedback helps me understand what matters and where to focus next.</p>`;
  html += `</div>`;

  html += `<div class="feedback-actions">`;
  html += `<a class="feedback-link feedback-link-bug" data-external-url="${repoBase}/issues/new?template=bug_report.yml">`;
  html += `<span class="feedback-link-icon">&#128027;</span>`;
  html += `<span class="feedback-link-text">`;
  html += `<strong>Report a Bug</strong>`;
  html += `<span class="feedback-link-desc">Something broken or not rendering correctly</span>`;
  html += `</span></a>`;

  html += `<a class="feedback-link feedback-link-feature" data-external-url="${repoBase}/issues/new?template=feature_request.yml">`;
  html += `<span class="feedback-link-icon">&#128161;</span>`;
  html += `<span class="feedback-link-text">`;
  html += `<strong>Request a Feature</strong>`;
  html += `<span class="feedback-link-desc">Suggest something new or an improvement</span>`;
  html += `</span></a>`;

  html += `<a class="feedback-link feedback-link-general" data-external-url="${repoBase}/issues/new">`;
  html += `<span class="feedback-link-icon">&#128172;</span>`;
  html += `<span class="feedback-link-text">`;
  html += `<strong>General Feedback</strong>`;
  html += `<span class="feedback-link-desc">Share how you use Org Viewer or just say hi</span>`;
  html += `</span></a>`;
  html += `</div>`;

  html += `</div>`;
  return html;
}

// ─── 7. Message Listener (Doc Map + Template Data) ───────────────

interface DocFileEntry {
  name: string;
  path: string;
  layer: "strategic" | "quickref" | "other";
  dir: string;
  tokens: number;
}

function setupMessageListener(): void {
  window.addEventListener("message", (event) => {
    const message = event.data;
    if (message.command === "scrollToLine") {
      scrollToLine(message.docUri as string, message.line as number);
    } else if (message.command === "docFileMap") {
      renderDocMap(message.files as DocFileEntry[]);
    } else if (message.command === "templateData") {
      templateRawOrg = message.raw as string;
      renderTemplate(message.html as string);
    } else if (message.command === "clipboardCopied") {
      const btn = document.querySelector(".template-copy-btn");
      if (btn) {
        btn.textContent = "Copied!";
        btn.classList.add("copied");
        setTimeout(() => {
          btn.textContent = "Copy to Clipboard";
          btn.classList.remove("copied");
        }, 2000);
      }
    }
  });
}

function renderTemplate(html: string): void {
  const container = document.querySelector(".template-container");
  if (!container) return;

  let markup = `<div class="template-copy-bar">`;
  markup += `<span class="template-title">Documentation Philosophy Template</span>`;
  markup += `<button class="template-copy-btn">Copy to Clipboard</button>`;
  markup += `</div>`;
  markup += `<div class="template-content">${html}</div>`;

  container.innerHTML = markup;

  const copyBtn = container.querySelector(".template-copy-btn");
  if (copyBtn) {
    copyBtn.addEventListener("click", () => {
      vscode.postMessage({ command: "copyToClipboard", text: templateRawOrg });
    });
  }
}

function renderDocMap(files: DocFileEntry[]): void {
  const container = document.querySelector(".doc-map-container");
  if (!container) return;

  const article = document.querySelector(".doc-preview") as HTMLElement | null;
  const currentFile = article?.dataset.currentFile || "";

  const strategic = files.filter((f) => f.layer === "strategic");
  const quickrefs = files.filter((f) => f.layer === "quickref");
  const other = files.filter((f) => f.layer === "other");

  const strategicTotal = strategic.reduce((s, f) => s + f.tokens, 0);
  const quickrefTotal = quickrefs.reduce((s, f) => s + f.tokens, 0);
  const otherTotal = other.reduce((s, f) => s + f.tokens, 0);
  const grandTotal = files.reduce((s, f) => s + f.tokens, 0);

  // Group quickrefs by directory
  const qrByDir = new Map<string, DocFileEntry[]>();
  for (const f of quickrefs) {
    const group = qrByDir.get(f.dir) || [];
    group.push(f);
    qrByDir.set(f.dir, group);
  }

  // Group other files by directory
  const otherByDir = new Map<string, DocFileEntry[]>();
  for (const f of other) {
    const key = f.dir || "(root)";
    const group = otherByDir.get(key) || [];
    group.push(f);
    otherByDir.set(key, group);
  }

  let html = `<div class="doc-map">`;
  html += `<h2 class="doc-map-title">Documentation Map</h2>`;
  html += `<p class="doc-map-subtitle">${files.length} .org files in workspace &middot; ${formatTokenCount(grandTotal)} tokens</p>`;

  // Helper: render token count span for a file
  const tokenSpan = (t: number) =>
    `<span class="doc-map-tokens" title="${t.toLocaleString()} tokens">${formatTokenCount(t)}</span>`;

  // Strategic layer
  if (strategic.length > 0) {
    html += `<div class="doc-map-section">`;
    html += `<div class="doc-map-section-header">`;
    html += `<span class="doc-map-layer-badge layer-strategic">Strategic</span>`;
    html += `<span class="doc-map-section-desc">Root-level documentation</span>`;
    html += `</div>`;
    html += `<div class="doc-map-tree">`;
    for (const f of strategic) {
      const active = f.path === currentFile ? " doc-map-active" : "";
      html += `<a class="doc-map-file doc-map-file-strategic${active}" data-path="${esc(f.path)}" title="${esc(f.path)}">`;
      html += `<span class="doc-map-icon">&#128196;</span>`;
      html += `<span class="doc-map-name">${esc(f.name)}</span>`;
      if (f.dir) html += `<span class="doc-map-dir">${esc(f.dir)}/</span>`;
      html += tokenSpan(f.tokens);
      html += `</a>`;
    }
    html += `</div>`;
    html += `<div class="doc-map-subtotal">`;
    html += `<span class="doc-map-subtotal-label">Strategic subtotal</span>`;
    html += `<span class="doc-map-subtotal-value">${formatTokenCount(strategicTotal)}</span>`;
    html += `</div>`;
    html += `</div>`;
  }

  // Quick reference layer
  if (qrByDir.size > 0) {
    html += `<div class="doc-map-section">`;
    html += `<div class="doc-map-section-header">`;
    html += `<span class="doc-map-layer-badge layer-quickref">Quick Reference</span>`;
    html += `<span class="doc-map-section-desc">Module-level detail docs</span>`;
    html += `</div>`;
    html += `<div class="doc-map-tree">`;

    for (const [dir, dirFiles] of qrByDir) {
      html += `<div class="doc-map-dir-group">`;
      html += `<div class="doc-map-dir-label">`;
      html += `<span class="doc-map-icon">&#128193;</span>`;
      html += `<span>${esc(dir)}/</span>`;
      html += `</div>`;

      for (const f of dirFiles) {
        const active = f.path === currentFile ? " doc-map-active" : "";
        html += `<a class="doc-map-file doc-map-file-quickref${active}" data-path="${esc(f.path)}" title="${esc(f.path)}">`;
        html += `<span class="doc-map-connector"></span>`;
        html += `<span class="doc-map-icon">&#128196;</span>`;
        html += `<span class="doc-map-name">${esc(f.name)}</span>`;
        html += tokenSpan(f.tokens);
        html += `</a>`;
      }
      html += `</div>`;
    }
    html += `</div>`;
    html += `<div class="doc-map-subtotal">`;
    html += `<span class="doc-map-subtotal-label">Quick Ref subtotal</span>`;
    html += `<span class="doc-map-subtotal-value">${formatTokenCount(quickrefTotal)}</span>`;
    html += `</div>`;
    html += `</div>`;
  }

  // Other files
  if (other.length > 0) {
    html += `<div class="doc-map-section">`;
    html += `<div class="doc-map-section-header">`;
    html += `<span class="doc-map-layer-badge layer-other">Other</span>`;
    html += `<span class="doc-map-section-desc">Additional .org files</span>`;
    html += `</div>`;
    html += `<div class="doc-map-tree">`;

    for (const [dir, dirFiles] of otherByDir) {
      if (dir !== "(root)") {
        html += `<div class="doc-map-dir-group">`;
        html += `<div class="doc-map-dir-label">`;
        html += `<span class="doc-map-icon">&#128193;</span>`;
        html += `<span>${esc(dir)}/</span>`;
        html += `</div>`;
      }

      for (const f of dirFiles) {
        const active = f.path === currentFile ? " doc-map-active" : "";
        const indent = dir !== "(root)" ? `<span class="doc-map-connector"></span>` : "";
        html += `<a class="doc-map-file doc-map-file-other${active}" data-path="${esc(f.path)}" title="${esc(f.path)}">`;
        html += indent;
        html += `<span class="doc-map-icon">&#128196;</span>`;
        html += `<span class="doc-map-name">${esc(f.name)}</span>`;
        if (dir === "(root)" && f.dir) {
          html += `<span class="doc-map-dir">${esc(f.dir)}/</span>`;
        }
        html += tokenSpan(f.tokens);
        html += `</a>`;
      }

      if (dir !== "(root)") {
        html += `</div>`;
      }
    }
    html += `</div>`;
    html += `<div class="doc-map-subtotal">`;
    html += `<span class="doc-map-subtotal-label">Other subtotal</span>`;
    html += `<span class="doc-map-subtotal-value">${formatTokenCount(otherTotal)}</span>`;
    html += `</div>`;
    html += `</div>`;
  }

  if (files.length === 0) {
    html += `<p class="doc-map-empty">No .org files found in the workspace.</p>`;
  }

  // Grand total
  if (files.length > 0) {
    html += `<div class="doc-map-grand-total">`;
    html += `<span class="doc-map-grand-total-label">Total</span>`;
    html += `<span class="doc-map-grand-total-value">${formatTokenCount(grandTotal)}</span>`;
    html += `</div>`;
  }

  html += `</div>`;
  container.innerHTML = html;

  // Attach click handlers to file links
  container.querySelectorAll<HTMLElement>(".doc-map-file").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.preventDefault();
      const path = el.dataset.path;
      if (path) {
        vscode.postMessage({ command: "openFile", path });
      }
    });
  });
}

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// ─── 8. Heading Flash Animation ──────────────────────────────────

function flashHeading(el: HTMLElement): void {
  el.classList.remove("heading-flash");
  // Force reflow so re-adding the class restarts the animation
  void el.offsetWidth;
  el.classList.add("heading-flash");
  el.addEventListener("animationend", () => {
    el.classList.remove("heading-flash");
  }, { once: true });
}

// ─── Heading Navigation ──────────────────────────────────────────

// The heading last navigated to. It stays active in the TOC until the user
// scrolls, so the highlight doesn't run through every section on the way, and
// so headings too close to either end of the document to be centered still count.
let pinnedHeading: HTMLElement | null = null;

/**
 * Center a heading in the viewport. Collapsed sections around it are expanded
 * to make it visible, but its own section stays as it is.
 */
function scrollToHeading(heading: HTMLElement): void {
  const section = heading.closest(".doc-section") ?? heading;
  expandSections(section.parentElement);
  pinnedHeading = heading;
  previewIsScrolling = true;

  // Measure the section, not the heading: a sticky heading reports where it is
  // stuck, which may be far from where its section starts.
  const offset = (window.innerHeight - heading.offsetHeight) / 2;
  window.scrollBy({
    top: section.getBoundingClientRect().top - offset,
    behavior: "smooth",
  });

  flashHeading(heading);
  updateActiveTocItem();
}

/** Expand every collapsed section containing the element. */
function expandSections(el: Element | null): void {
  let section = el?.closest(".doc-section") ?? null;
  while (section) {
    const body = section.querySelector(":scope > .section-body");
    if (body?.classList.contains("collapsed")) {
      body.classList.remove("collapsed");
      section.classList.remove("is-collapsed");
      const toggle = section.querySelector(":scope > .section-heading .section-toggle");
      if (toggle) toggle.textContent = "\u25BC";
    }
    section = section.parentElement?.closest(".doc-section") ?? null;
  }
}

// ─── 9. Scroll Spy ──────────────────────────────────────────────

function setupScrollSpy(): void {
  if (!document.querySelector(".section-heading")) return;

  let ticking = false;

  window.addEventListener("scroll", () => {
    if (!ticking) {
      requestAnimationFrame(() => {
        updateActiveTocItem();
        ticking = false;
      });
      ticking = true;
    }
  });

  // Scroll events don't say who scrolled, so watch for user input instead.
  for (const type of ["wheel", "touchmove", "keydown", "pointerdown"]) {
    window.addEventListener(type, () => { pinnedHeading = null; }, { passive: true });
  }

  updateActiveTocItem();
}

function findActiveHeading(): HTMLElement | null {
  // Where navigation puts headings
  const line = referenceOffset(window.scrollY, viewportHeight(), maxScroll());
  let current: HTMLElement | null = null;

  for (const heading of document.querySelectorAll<HTMLElement>(".section-heading")) {
    // Headings inside collapsed sections have no position
    if (heading.offsetParent === null) continue;

    const section = heading.closest(".doc-section") ?? heading;
    if (current && section.getBoundingClientRect().top > line + 1) break;
    current = heading;
  }

  return current;
}

function updateActiveTocItem(): void {
  const current = pinnedHeading ?? findActiveHeading();

  document.querySelectorAll(".toc-item.active").forEach((el) => {
    el.classList.remove("active");
  });

  if (current) {
    const id = current.getAttribute("data-toc-id");
    const tocItem = document.querySelector(
      `.toc-item[data-toc-id="${id}"]`
    ) as HTMLElement | null;
    if (tocItem) {
      tocItem.classList.add("active");
      // Scroll the TOC container directly to keep the active item visible
      // without affecting the main document scroll position
      const tocItems = tocItem.closest(".toc-items") as HTMLElement | null;
      const tocNav = tocItem.closest(".doc-toc") as HTMLElement | null;
      if (tocNav) {
        const navRect = tocNav.getBoundingClientRect();
        const itemRect = tocItem.getBoundingClientRect();
        // If the active item is outside the visible area of the TOC, scroll it into view
        if (itemRect.top < navRect.top || itemRect.bottom > navRect.bottom) {
          tocNav.scrollTop += itemRect.top - navRect.top - navRect.height / 2 + itemRect.height / 2;
        }
      }
    }
  }
}

// ─── 10. Internal Anchor Links ───────────────────────────────────

function setupAnchorLinks(): void {
  document.addEventListener("click", (e) => {
    const link = (e.target as HTMLElement).closest("a");
    if (!link) return;

    const href = link.getAttribute("href");
    if (!href || !href.startsWith("#")) return;

    const targetId = href.slice(1);
    if (!targetId) return;

    const target = document.getElementById(targetId);
    if (!target) return;

    e.preventDefault();

    // Expand any collapsed ancestor sections so the target is visible
    expandSections(target);

    const heading = target.closest<HTMLElement>(".section-heading");
    if (heading) {
      scrollToHeading(heading);
      return;
    }

    previewIsScrolling = true;
    target.scrollIntoView({ behavior: "smooth", block: "center" });
    const parentHeading = target.closest(".doc-section")?.querySelector<HTMLElement>(":scope > .section-heading");
    flashHeading(parentHeading || (target as HTMLElement));
  });
}

// ─── 11. Restore TOC Collapse State ─────────────────────────────

function restoreTocState(): void {
  const state = vscode.getState() as WebviewState | undefined;
  if (!state?.tocCollapsed) return;

  const nav = document.querySelector(".doc-toc");
  if (!nav) return;

  nav.classList.add("toc-collapsed");
  document.body.classList.add("toc-collapsed");
  const collapseBtn = nav.querySelector(".toc-collapse-btn");
  if (collapseBtn) {
    collapseBtn.textContent = "\u00BB"; // »
    collapseBtn.title = "Expand sidebar";
  }
}

// ─── 12. Scroll Sync ────────────────────────────────────────────

// Whether the preview was scrolled by the user rather than by the editor or by
// its content changing. Only then may it scroll the editor.
let previewIsScrolling = false;

function setupScrollSync(): void {
  for (const type of ["wheel", "touchmove", "keydown", "pointerdown"]) {
    window.addEventListener(type, () => { previewIsScrolling = true; }, { passive: true });
  }

  let ticking = false;
  window.addEventListener("scroll", () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => {
      ticking = false;
      if (previewIsScrolling) reportScroll();
    });
  });

  vscode.postMessage({ command: "ready", docUri: previewArticle()?.dataset.docUri });
}

/** Tell the editor which line the preview is at. */
function reportScroll(): void {
  const article = previewArticle();
  if (!article) return;

  const y = window.scrollY + referenceOffset(window.scrollY, viewportHeight(), maxScroll());
  vscode.postMessage({
    command: "previewScrolled",
    docUri: article.dataset.docUri,
    line: yToLine(lineAnchors(article), y),
  });
}

/** Scroll the preview to a source line, following the editor. */
function scrollToLine(docUri: string, line: number): void {
  const article = previewArticle();
  if (!article || article.dataset.docUri !== docUri) return;

  previewIsScrolling = false;
  pinnedHeading = null;
  const y = lineToY(lineAnchors(article), line);
  window.scrollTo({ top: scrollToReference(y, viewportHeight(), maxScroll()) });
}

/** The previewed document, unless another tab (like the Doc Map) is shown. */
function previewArticle(): HTMLElement | null {
  const article = document.querySelector<HTMLElement>(".doc-preview");
  return article && article.style.display !== "none" ? article : null;
}

/** Positions of the source lines whose elements are visible, in order. */
function lineAnchors(article: HTMLElement): LineAnchor[] {
  const anchors: LineAnchor[] = [];

  for (const el of article.querySelectorAll<HTMLElement>("[data-line]")) {
    if (el.getClientRects().length === 0) continue; // In a collapsed section

    const section = el.matches(".section-heading") ? el.closest(".doc-section") : null;
    const line = Number(el.dataset.line);
    // Headings are sticky, but their section isn't
    const y = (section ?? el).getBoundingClientRect().top + window.scrollY;
    const collapsed = section?.classList.contains("is-collapsed") ?? false;

    const last = anchors[anchors.length - 1];
    if (!last) anchors.push({ line: 0, y: 0, collapsed });
    else if (line > last.line && y > last.y) anchors.push({ line, y, collapsed });
  }

  if (anchors.length === 0) anchors.push({ line: 0, y: 0, collapsed: false });
  const lineCount = Number(article.dataset.lineCount);
  const end = document.documentElement.scrollHeight;
  if (lineCount > anchors[anchors.length - 1].line) {
    anchors.push({ line: lineCount, y: end, collapsed: false });
  }
  return anchors;
}

/** Unlike window.innerHeight, this excludes the horizontal scrollbar. */
function viewportHeight(): number {
  return document.documentElement.clientHeight;
}

function maxScroll(): number {
  return document.documentElement.scrollHeight - viewportHeight();
}
