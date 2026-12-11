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
 * 9. Templates tab — documentation templates with copy-to-clipboard
 * 10. Mermaid diagrams
 * 11. Math rendering (KaTeX)
 * 12. Scroll sync with the editor
 */

import hljs from "highlight.js/lib/common";
import katex from "katex";
import { lineToY, referenceOffset, scrollToReference, yToLine } from "./scrollMath";
import type { LineAnchor } from "./scrollMath";
import { renderMermaidDiagrams } from "./webview/mermaid";
import { createFoldControls, setCollapsed, updateFoldControls } from "./webview/folding";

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

document.addEventListener("DOMContentLoaded", async () => {
  await renderMermaidDiagrams(copyText);
  renderMath();
  highlightCode();
  buildSections();
  setStickyOffsets();
  linkifyFileReferences();
  buildToc();
  buildViewToggle();
  setStickyOffsets();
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

// ─── Math Rendering ──────────────────────────────────────────────

// Must run before highlightCode(), which would pick up the same <code> nodes.
// KaTeX renders here rather than in the parser because it needs inline styles:
// the CSP blocks them in HTML, but not when set through the DOM.
function renderMath(): void {
  // Markdown math is in <code class="language-math">, Org math in <span> and <div>
  const selector = "code.language-math, .math-inline, .math-display";
  document.querySelectorAll<HTMLElement>(selector).forEach((code) => {
    const inPre = code.parentElement?.tagName === "PRE";
    const isBlock = inPre || code.tagName === "DIV";
    const target = document.createElement(isBlock ? "div" : "span");
    // KaTeX has no multline environment
    const tex = (code.textContent || "").replace(/\{multline(\*?)\}/g, "{gather$1}");
    katex.render(tex, target, {
      displayMode: isBlock || code.classList.contains("math-display"),
      throwOnError: false,
      strict: "ignore",
    });
    const replaced = inPre ? code.parentElement! : code;
    const line = code.dataset.line ?? replaced.dataset.line;
    if (line) target.dataset.line = line;
    replaced.replaceWith(target);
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
        const target = e.target as HTMLElement;
        if (target.closest("a") || target.closest(".file-ref")) return;
        if (!target.closest(".section-toggle") && jumpToSectionStart(section, child as HTMLElement)) return;
        // Clicks on the empty space next to the title don't count
        if (target === child) return;

        setCollapsed(section, !section.classList.contains("is-collapsed"));
        markCollapsedInToc();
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
  // Headings stick below the toolbar, which is sticky too
  const toolbar = document.querySelector<HTMLElement>(".view-toggle-bar")?.offsetHeight ?? 0;

  headings.forEach((heading, index) => {
    heading.setAttribute("data-toc-id", String(index));

    let top = toolbar;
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
      parent.closest(".katex") ||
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
        vscode.postMessage({ command: "openLink", href: ref });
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
  // Folds the section marked in the TOC
  nav.appendChild(createFoldControls("toc-fold-controls", foldKeepingPosition, () =>
    (pinnedHeading ?? findActiveHeading())?.closest<HTMLElement>(".doc-section") ?? null
  ));

  const list = document.createElement("div");
  list.className = "toc-items";

  fillToc(list);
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
  markCollapsedInToc();
}

function fillToc(list: HTMLElement): void {
  const headings = document.querySelectorAll<HTMLElement>(".section-heading");

  headings.forEach((heading) => {
    const id = heading.getAttribute("data-toc-id") || "";
    const level = headingLevel(heading);

    const clone = heading.cloneNode(true) as HTMLElement;
    const toggleEl = clone.querySelector(".section-toggle");
    if (toggleEl) toggleEl.remove();
    // KaTeX repeats each formula for accessibility; keep only its source.
    clone.querySelectorAll(".katex").forEach((el) => {
      el.replaceWith(el.querySelector("annotation")?.textContent || "");
    });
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
}

/** Show in the TOC which sections are collapsed, and which headings that hides. */
function markCollapsedInToc(): void {
  document.querySelectorAll<HTMLElement>(".toc-item").forEach((item) => {
    const id = item.getAttribute("data-toc-id");
    const section = document.querySelector(`.section-heading[data-toc-id="${id}"]`)?.parentElement;
    const collapsed = section?.classList.contains("is-collapsed") ?? false;
    const hidden = Boolean(section?.parentElement?.closest(".is-collapsed"));
    item.classList.toggle("toc-item-collapsed", collapsed);
    item.classList.toggle("toc-item-parent", Boolean(section?.querySelector(":scope > .section-body > .doc-section")));
    item.classList.toggle("toc-item-hidden", hidden);
  });
  updateFoldControls();
}

/**
 * Collapse or expand sections, keeping the heading being read where it is:
 * the one of the section being folded, if any. If it gets hidden, the heading
 * of the collapsed section around it is kept.
 */
function foldKeepingPosition(change: () => void, folded: HTMLElement | null): void {
  const foldedHeading = folded?.querySelector<HTMLElement>(":scope > .section-heading") ?? null;
  const reading = foldedHeading ?? findActiveHeading();
  const before = new Map<Element, { heading: number; section: number }>();
  for (let el = reading?.closest(".doc-section"); el; el = el.parentElement?.closest(".doc-section")) {
    const heading = el.querySelector(":scope > .section-heading")!;
    before.set(el, {
      heading: Math.max(0, heading.getBoundingClientRect().top),
      section: el.getBoundingClientRect().top,
    });
  }

  change();

  // The outermost collapsed section around the heading, which is the visible
  // one, or else its own section
  let anchor: Element | undefined;
  for (const el of before.keys()) {
    if (!anchor || el.classList.contains("is-collapsed")) anchor = el;
  }
  if (anchor) {
    const old = before.get(anchor)!;
    // A collapsed section keeps its heading in place, an open one its content
    const moved = anchor.classList.contains("is-collapsed")
      ? anchor.querySelector(":scope > .section-heading")!.getBoundingClientRect().top - old.heading
      : anchor.getBoundingClientRect().top - old.section;
    window.scrollBy({ top: moved });
  }

  // Keep folding the same section, wherever it ends up
  pinnedHeading = foldedHeading;
  markCollapsedInToc();
  updateActiveTocItem();
}

/** Update the TOC after the document has changed. */
function updateToc(): void {
  const list = document.querySelector<HTMLElement>(".doc-toc .toc-items");
  if (!list) {
    buildToc();
    restoreTocState();
    return;
  }

  const article = document.querySelector<HTMLElement>(".doc-preview");
  const badge = document.querySelector<HTMLElement>(".toc-token-count");
  const tokens = parseInt(article?.dataset.tokenCount || "0", 10);
  if (badge && tokens) {
    badge.textContent = formatTokenCount(tokens) + " tokens";
    badge.title = `${tokens.toLocaleString()} tokens (cl100k estimate)`;
  }

  list.innerHTML = "";
  fillToc(list);
  markCollapsedInToc();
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
const templateSources: Record<string, string> = {};
let activeTemplate = "";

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
  templateBtn.textContent = "Templates";
  templateBtn.setAttribute("data-view", "template");

  const feedbackBtn = document.createElement("button");
  feedbackBtn.className = "view-toggle-btn";
  feedbackBtn.textContent = "Feedback";
  feedbackBtn.setAttribute("data-view", "feedback");

  bar.appendChild(previewBtn);
  bar.appendChild(mapBtn);
  bar.appendChild(templateBtn);
  bar.appendChild(feedbackBtn);

  const swapBtn = document.createElement("button");
  swapBtn.className = "view-toggle-btn view-swap-btn";
  swapBtn.textContent = "⇄"; // ⇄
  swapBtn.title = "Swap sides with the editor";
  swapBtn.setAttribute("aria-label", swapBtn.title);
  swapBtn.addEventListener("click", () => vscode.postMessage({ command: "swapWithEditor" }));
  const foldControls = createFoldControls("toolbar-fold-controls", foldKeepingPosition);
  bar.appendChild(foldControls);
  bar.appendChild(swapBtn);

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
  templateContainer.innerHTML = `<div class="doc-map-loading">Loading templates...</div>`;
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
    foldControls.hidden = activeBtn !== previewBtn;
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
      vscode.postMessage({ command: "getTemplateList" });
    }
  });

  feedbackBtn.addEventListener("click", () => {
    activateTab(feedbackBtn);
    feedbackContainer.style.display = "";
  });
}

function buildFeedbackPage(): string {
  const repoBase = "https://github.com/ESSO0428/org-viewer";
  let html = `<div class="feedback-page">`;

  html += `<h2 class="feedback-title">Hi, thanks for using Org Viewer Community</h2>`;

  html += `<div class="feedback-note">`;
  html += `<p>This is an unofficial fork of <strong>Org Viewer</strong>, created by Johannes Backer. `;
  html += `Please report problems with this version here rather than to the original project.</p>`;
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
  html += `<span class="feedback-link-desc">Share how you use Org Viewer Community or just say hi</span>`;
  html += `</span></a>`;
  html += `</div>`;

  html += `</div>`;
  return html;
}

// ─── 7. Message Listener (Doc Map + Template Data) ───────────────

interface DocFileEntry {
  name: string;
  path: string;
  layer: "strategic" | "strategic-1b" | "quickref" | "other";
  dir: string;
  tokens: number;
}

function setupMessageListener(): void {
  window.addEventListener("message", (event) => {
    const message = event.data;
    if (message.command === "contentUpdate") {
      updateContent(message);
    } else if (message.command === "scrollToLine") {
      scrollToLine(message.docUri as string, message.line as number);
    } else if (message.command === "scrollToFragment") {
      const target = message.fragment ? findFragment(message.fragment as string) : null;
      if (target) goTo(target);
      else if (!message.fragment) window.scrollTo(0, 0);
    } else if (message.command === "docFileMap") {
      renderDocMap(message.files as DocFileEntry[]);
    } else if (message.command === "templateList") {
      renderTemplateList(message.templates as TemplateEntry[]);
    } else if (message.command === "templateData") {
      templateSources[message.id] = message.raw as string;
      renderTemplate(message.id as string, message.html as string);
    } else if (message.command === "clipboardCopied") {
      const btn = document.querySelector(".template-copy-btn");
      if (btn) {
        btn.textContent = "Copied!";
        btn.classList.add("copied");
        setTimeout(() => {
          btn.textContent = "Copy .org to Clipboard";
          btn.classList.remove("copied");
        }, 2000);
      }
    }
  });
}

function copyText(text: string): void {
  vscode.postMessage({ command: "copyToClipboard", text });
}

interface ContentUpdate {
  html: string;
  tokens: number;
  lineCount: number;
  docUri: string;
  currentFile: string;
}

/** Replace the document without reloading the page, keeping its state. */
async function updateContent(update: ContentUpdate): Promise<void> {
  const article = document.querySelector<HTMLElement>(".doc-preview");
  if (!article) return;

  const scrollY = window.scrollY;
  const collapsed = new Set<string>();
  article
    .querySelectorAll<HTMLElement>(".doc-section.is-collapsed > .section-heading")
    .forEach((heading) => collapsed.add(headingText(heading)));

  // Content changing under the preview must not scroll the editor
  previewIsScrolling = false;
  pinnedHeading = null;

  article.dataset.tokenCount = String(update.tokens);
  article.dataset.lineCount = String(update.lineCount);
  article.dataset.docUri = update.docUri;
  article.dataset.currentFile = update.currentFile;
  article.innerHTML = update.html;

  await renderMermaidDiagrams(copyText);
  renderMath();
  highlightCode();
  buildSections();
  setStickyOffsets();
  linkifyFileReferences();

  article.querySelectorAll<HTMLElement>(".section-heading").forEach((heading) => {
    if (!collapsed.has(headingText(heading))) return;
    const section = heading.closest(".doc-section");
    if (section) setCollapsed(section, true);
  });

  updateToc();
  window.scrollTo(0, scrollY);
  updateActiveTocItem();
}

function headingText(heading: HTMLElement): string {
  const clone = heading.cloneNode(true) as HTMLElement;
  clone.querySelector(".section-toggle")?.remove();
  return clone.textContent?.trim() || "";
}

interface TemplateEntry {
  id: string;
  title: string;
}

function renderTemplateList(templates: TemplateEntry[]): void {
  const container = document.querySelector(".template-container");
  if (!container) return;

  if (templates.length === 0) {
    container.innerHTML = `<div class="doc-map-loading">No templates found.</div>`;
    return;
  }

  let markup = `<div class="template-nav">`;
  for (const { id, title } of templates) {
    markup += `<button class="template-nav-btn" data-template-id="${esc(id)}">${esc(title)}</button>`;
  }
  markup += `</div>`;
  markup += `<div class="template-body"><div class="doc-map-loading">Select a template above</div></div>`;
  container.innerHTML = markup;

  const buttons = container.querySelectorAll<HTMLElement>(".template-nav-btn");
  buttons.forEach((button) => {
    button.addEventListener("click", () => {
      const id = button.dataset.templateId;
      if (!id || id === activeTemplate) return;

      buttons.forEach((other) => other.classList.remove("active"));
      button.classList.add("active");
      activeTemplate = id;

      const body = container.querySelector(".template-body");
      if (body) body.innerHTML = `<div class="doc-map-loading">Loading template...</div>`;
      vscode.postMessage({ command: "getTemplate", id });
    });
  });
  buttons[0].click();
}

function renderTemplate(id: string, html: string): void {
  const body = document.querySelector(".template-container .template-body");
  if (!body) return;

  let markup = `<div class="template-copy-bar">`;
  markup += `<button class="template-copy-btn">Copy .org to Clipboard</button>`;
  markup += `</div>`;
  markup += `<div class="template-content">${html}</div>`;
  body.innerHTML = markup;

  body.querySelector(".template-copy-btn")?.addEventListener("click", () => {
    copyText(templateSources[id]);
  });
}

function renderDocMap(files: DocFileEntry[]): void {
  const container = document.querySelector(".doc-map-container");
  if (!container) return;

  const article = document.querySelector(".doc-preview") as HTMLElement | null;
  const currentFile = article?.dataset.currentFile || "";

  const strategic = files.filter((f) => f.layer === "strategic");
  const subProject = files.filter((f) => f.layer === "strategic-1b");
  const quickrefs = files.filter((f) => f.layer === "quickref");
  const other = files.filter((f) => f.layer === "other");

  // Quick references belong to the sub-project whose directory they are in
  const projectDirs = [...new Set(subProject.map((f) => f.dir))].sort();
  const projectOf = (f: DocFileEntry) =>
    projectDirs.find((dir) => f.path.startsWith(dir + "/"));
  const rootQuickrefs = quickrefs.filter((f) => !projectOf(f));
  const projectQuickrefs = quickrefs.filter((f) => projectOf(f));

  const tokens = (entries: DocFileEntry[]) => entries.reduce((sum, f) => sum + f.tokens, 0);
  const groupBy = (entries: DocFileEntry[], key: (f: DocFileEntry) => string) => {
    const groups = new Map<string, DocFileEntry[]>();
    for (const f of entries) {
      groups.set(key(f), [...(groups.get(key(f)) || []), f]);
    }
    return groups;
  };

  const connector = `<span class="doc-map-connector"></span>`;
  const fileLink = (f: DocFileEntry, kind: string, depth: number, showDir = false) => {
    const active = f.path === currentFile ? " doc-map-active" : "";
    let link = `<a class="doc-map-file doc-map-file-${kind}${active}" data-path="${esc(f.path)}" title="${esc(f.path)}">`;
    link += connector.repeat(depth);
    link += `<span class="doc-map-icon">&#128196;</span>`;
    link += `<span class="doc-map-name">${esc(f.name)}</span>`;
    if (showDir && f.dir) link += `<span class="doc-map-dir">${esc(f.dir)}/</span>`;
    link += `<span class="doc-map-tokens" title="${f.tokens.toLocaleString()} tokens">${formatTokenCount(f.tokens)}</span>`;
    return link + `</a>`;
  };
  const dirLabel = (dir: string, nested = false) =>
    `<div class="doc-map-dir-label${nested ? " doc-map-qr-subdir" : ""}">${nested ? connector : ""}<span class="doc-map-icon">&#128193;</span><span>${esc(dir)}/</span></div>`;
  const dirGroup = (content: string) => `<div class="doc-map-dir-group">${content}</div>`;
  const section = (layer: string, title: string, desc: string, tree: string, total: number) =>
    `<div class="doc-map-section">
      <div class="doc-map-section-header">
        <span class="doc-map-layer-badge layer-${layer}">${title}</span>
        <span class="doc-map-section-desc">${desc}</span>
      </div>
      <div class="doc-map-tree">${tree}</div>
      <div class="doc-map-subtotal">
        <span class="doc-map-subtotal-label">${title} subtotal</span>
        <span class="doc-map-subtotal-value">${formatTokenCount(total)}</span>
      </div>
    </div>`;

  let html = `<div class="doc-map">`;
  html += `<h2 class="doc-map-title">Documentation Map</h2>`;
  html += `<p class="doc-map-subtitle">${files.length} .org files in workspace &middot; ${formatTokenCount(tokens(files))} tokens</p>`;

  if (strategic.length > 0 || rootQuickrefs.length > 0) {
    let tree = strategic.map((f) => fileLink(f, "strategic", 0, true)).join("");
    if (rootQuickrefs.length > 0) {
      tree += `<div class="doc-map-qr-divider">Quick References</div>`;
      for (const [dir, entries] of groupBy(rootQuickrefs, (f) => f.dir)) {
        tree += dirGroup(dirLabel(dir) + entries.map((f) => fileLink(f, "quickref", 1)).join(""));
      }
    }
    html += section("strategic", "Strategic (1A)", "Root-level documentation", tree,
      tokens(strategic) + tokens(rootQuickrefs));
  }

  if (subProject.length > 0) {
    let tree = "";
    for (const [dir, entries] of groupBy(subProject, (f) => f.dir)) {
      let group = dirLabel(dir) + entries.map((f) => fileLink(f, "strategic-1b", 1)).join("");
      const refs = projectQuickrefs.filter((f) => projectOf(f) === dir);
      for (const [refDir, refEntries] of groupBy(refs, (f) => f.dir)) {
        const label = refDir.startsWith(dir + "/") ? refDir.slice(dir.length + 1) : refDir;
        group += dirLabel(label, true);
        group += refEntries.map((f) => fileLink(f, "quickref", 2)).join("");
      }
      tree += dirGroup(group);
    }
    html += section("strategic-1b", "Strategic (1B)", "Sub-project documentation", tree,
      tokens(subProject) + tokens(projectQuickrefs));
  }

  if (other.length > 0) {
    let tree = "";
    for (const [dir, entries] of groupBy(other, (f) => f.dir)) {
      tree += dir
        ? dirGroup(dirLabel(dir) + entries.map((f) => fileLink(f, "other", 1)).join(""))
        : entries.map((f) => fileLink(f, "other", 0)).join("");
    }
    html += section("other", "Other", "Additional .org files", tree, tokens(other));
  }

  if (files.length === 0) {
    html += `<p class="doc-map-empty">No .org files found in the workspace.</p>`;
  } else {
    html += `<div class="doc-map-grand-total">`;
    html += `<span class="doc-map-grand-total-label">Total</span>`;
    html += `<span class="doc-map-grand-total-value">${formatTokenCount(tokens(files))}</span>`;
    html += `</div>`;
  }
  html += `</div>`;

  container.innerHTML = html;

  container.querySelectorAll<HTMLElement>(".doc-map-file").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.preventDefault();
      const path = el.dataset.path;
      if (path) vscode.postMessage({ command: "openFile", path });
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

/**
 * If a heading is stuck to the top, scroll back to where its section starts,
 * leaving the heading where it is. Returns whether it was stuck.
 */
function jumpToSectionStart(section: HTMLElement, heading: HTMLElement): boolean {
  const offset = heading.getBoundingClientRect().top - section.getBoundingClientRect().top;
  if (offset < 1) return false;

  pinnedHeading = heading;
  previewIsScrolling = true;
  window.scrollBy({ top: -offset, behavior: "smooth" });
  flashHeading(heading);
  return true;
}

/** Expand every collapsed section containing the element. */
function expandSections(el: Element | null): void {
  let section = el?.closest(".doc-section") ?? null;
  while (section) {
    setCollapsed(section, false);
    section = section.parentElement?.closest(".doc-section") ?? null;
  }
  markCollapsedInToc();
}

// ─── 9. Scroll Spy ──────────────────────────────────────────────

function setupScrollSpy(): void {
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
    window.addEventListener(type, (e) => {
      // Except the controls that fold the section marked in the TOC
      if ((e.target as Element).closest?.(".toc-fold-controls")) return;
      pinnedHeading = null;
    }, { passive: true });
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
        // The fold controls stick to the top of the TOC
        const top = tocNav.querySelector(".toc-fold-controls")?.getBoundingClientRect().bottom ?? navRect.top;
        // If the active item is outside the visible area of the TOC, scroll it into view
        if (itemRect.top < top || itemRect.bottom > navRect.bottom) {
          tocNav.scrollTop += itemRect.top - navRect.top - navRect.height / 2 + itemRect.height / 2;
        }
      }
    }
  }
  updateFoldControls();
}

// ─── 10. Internal Anchor Links ───────────────────────────────────

function setupAnchorLinks(): void {
  document.addEventListener("click", (e) => {
    const link = (e.target as HTMLElement).closest("a");
    const href = link?.getAttribute("href");
    if (!link || !href || link.matches(".file-ref")) return;

    // Org links to headings look like "*Heading"
    if (href.startsWith("#") || href.startsWith("*")) {
      const target = findFragment(href.replace(/^#/, ""));
      if (!target) return;
      e.preventDefault();
      goTo(target);
    } else if (link.closest(".doc-preview") && isFileLink(href)) {
      e.preventDefault();
      vscode.postMessage({ command: "openLink", href });
    }
  });
}

/** Whether a link is to a local file rather than a website. */
function isFileLink(href: string): boolean {
  const scheme = /^([a-z][a-z0-9+.-]+):/i.exec(href)?.[1].toLowerCase();
  return !href.startsWith("//") && (!scheme || scheme === "file" || /^[^/]*\.\w+:\d+$/.test(href));
}

/** Find what a link's fragment refers to: an ID, or a heading's title. */
function findFragment(fragment: string): HTMLElement | null {
  let id = fragment;
  try {
    id = decodeURIComponent(fragment);
  } catch {
    // Not encoded
  }

  const title = id.replace(/^\*+\s*/, "");
  return (
    document.getElementById(id) ??
    document.getElementById(id.toLowerCase()) ??
    Array.from(document.querySelectorAll<HTMLElement>(".section-heading"))
      .find((heading) => headingText(heading) === title) ??
    null
  );
}

/** Scroll to an element and flash its heading. */
function goTo(target: HTMLElement): void {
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
  flashHeading(parentHeading || target);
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
