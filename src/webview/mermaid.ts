/**
 * Renders Mermaid code blocks as diagrams that can be zoomed and panned.
 * Mermaid itself is loaded by a separate <script> tag.
 */

declare const mermaid:
  | {
      initialize(config: unknown): void;
      run(options: { nodes: HTMLElement[] }): Promise<void>;
    }
  | undefined;

function themeVariables(dark: boolean) {
  return {
    darkMode: dark,
    background: dark ? "#1e1e1e" : "#ffffff",
    primaryColor: dark ? "#1b3a5c" : "#dbeafe",
    primaryBorderColor: dark ? "#4fc1ff" : "#2563eb",
    primaryTextColor: dark ? "#d4d4d4" : "#1e293b",
    mainBkg: dark ? "#1b3a5c" : "#dbeafe",
    nodeBkg: dark ? "#1b3a5c" : "#dbeafe",
    nodeBorder: dark ? "#4fc1ff" : "#2563eb",
    secondaryColor: dark ? "#2d2540" : "#ede9fe",
    secondaryBorderColor: dark ? "#c586c0" : "#7c3aed",
    secondaryTextColor: dark ? "#d4d4d4" : "#1e293b",
    tertiaryColor: dark ? "#1a2a3a" : "#f0f9ff",
    tertiaryBorderColor: dark ? "#9cdcfe" : "#0284c7",
    tertiaryTextColor: dark ? "#d4d4d4" : "#1e293b",
    clusterBkg: dark ? "#1e2a36" : "#f8fafc",
    clusterBorder: dark ? "#3c5068" : "#cbd5e1",
    titleColor: dark ? "#d4d4d4" : "#1e293b",
    lineColor: dark ? "#9cdcfe" : "#3b82f6",
    arrowheadColor: dark ? "#9cdcfe" : "#3b82f6",
    edgeLabelBackground: dark ? "#252526" : "#f1f5f9",
    actorBkg: dark ? "#1b3a5c" : "#dbeafe",
    actorBorder: dark ? "#4fc1ff" : "#2563eb",
    actorTextColor: dark ? "#d4d4d4" : "#1e293b",
    actorLineColor: dark ? "#3c5068" : "#94a3b8",
    signalColor: dark ? "#9cdcfe" : "#3b82f6",
    signalTextColor: dark ? "#d4d4d4" : "#1e293b",
    labelBoxBkgColor: dark ? "#0f1e2d" : "#f1f5f9",
    labelBoxBorderColor: dark ? "#3c5068" : "#94a3b8",
    labelTextColor: dark ? "#9cdcfe" : "#3b82f6",
    loopTextColor: dark ? "#9cdcfe" : "#3b82f6",
    noteBkgColor: dark ? "#1e2a36" : "#fefce8",
    noteBorderColor: dark ? "#3c5068" : "#ca8a04",
    noteTextColor: dark ? "#d4d4d4" : "#1e293b",
    activationBkgColor: dark ? "#1b3a5c" : "#dbeafe",
    activationBorderColor: dark ? "#4fc1ff" : "#2563eb",
    taskBkgColor: dark ? "#1b3a5c" : "#dbeafe",
    taskBorderColor: dark ? "#4fc1ff" : "#2563eb",
    taskTextColor: dark ? "#d4d4d4" : "#1e293b",
    taskTextOutsideColor: dark ? "#d4d4d4" : "#1e293b",
    taskTextLightColor: dark ? "#d4d4d4" : "#ffffff",
    taskTextDarkColor: dark ? "#d4d4d4" : "#1e293b",
    activeTaskBkgColor: dark ? "#2d2540" : "#ede9fe",
    activeTaskBorderColor: dark ? "#c586c0" : "#7c3aed",
    doneTaskBkgColor: dark ? "#1a3a2a" : "#dcfce7",
    doneTaskBorderColor: dark ? "#4ec9b0" : "#16a34a",
    critBkgColor: dark ? "#3a1a1a" : "#fee2e2",
    critBorderColor: dark ? "#f48771" : "#dc2626",
    critTextColor: dark ? "#f48771" : "#dc2626",
    sectionBkgColor: dark ? "#0f1e2d" : "#f8fafc",
    altSectionBkgColor: dark ? "#141c25" : "#f1f5f9",
    sectionBkgColor2: dark ? "#0f1e2d" : "#f8fafc",
    gridColor: dark ? "#2a3a4a" : "#e2e8f0",
    todayLineColor: dark ? "#c586c0" : "#7c3aed",
    fontFamily: 'var(--vscode-editor-fontFamily, "Segoe UI", system-ui, sans-serif)',
    fontSize: "13px",
  };
}

interface Diagram {
  viewport: HTMLElement;
  canvas: HTMLElement;
  target: HTMLElement;
  zoomIn: HTMLElement;
  zoomOut: HTMLElement;
  reset: HTMLElement;
}

export async function renderMermaidDiagrams(copy: (text: string) => void): Promise<void> {
  const blocks = document.querySelectorAll<HTMLElement>("pre > code.language-mermaid");
  if (blocks.length === 0 || typeof mermaid === "undefined") return;

  const { classList } = document.body;
  const dark =
    classList.contains("vscode-dark") || classList.contains("vscode-high-contrast");
  mermaid.initialize({
    startOnLoad: false,
    theme: "base",
    securityLevel: "loose",
    themeVariables: themeVariables(dark),
  });

  // Replace all blocks first, then render the diagrams one at a time
  for (const diagram of Array.from(blocks, replaceBlock)) {
    try {
      await mermaid.run({ nodes: [diagram.target] });
      // Let the layout settle before measuring
      await new Promise((resolve) => requestAnimationFrame(resolve));
      setupPanZoom(diagram);
    } catch (err) {
      showError(diagram.target, errorMessage(err), copy);
    }
  }
}

function replaceBlock(code: HTMLElement): Diagram {
  const button = (name: string, text: string, title: string) => {
    const el = document.createElement("button");
    el.className = `mermaid-btn mermaid-zoom-${name}`;
    el.textContent = text;
    el.title = title;
    return el;
  };
  const div = (className: string, ...children: Node[]) => {
    const el = document.createElement("div");
    el.className = className;
    el.append(...children);
    return el;
  };

  const zoomIn = button("in", "+", "Zoom in");
  const zoomOut = button("out", "\u2212", "Zoom out");
  const reset = button("reset", "\u22A1", "Reset view");
  const label = document.createElement("span");
  label.className = "mermaid-controls-label";
  label.textContent = "scroll to zoom \u00B7 drag to pan";

  const target = div("mermaid", document.createTextNode(code.textContent || ""));
  const canvas = div("mermaid-canvas", target);
  const viewport = div("mermaid-viewport", canvas);
  const controls = div("mermaid-controls", zoomIn, zoomOut, reset, label);
  const wrap = div("mermaid-wrap", controls, viewport);
  if (code.dataset.line) wrap.dataset.line = code.dataset.line;
  code.parentElement!.replaceWith(wrap);

  return { viewport, canvas, target, zoomIn, zoomOut, reset };
}

function setupPanZoom({ viewport, canvas, zoomIn, zoomOut, reset }: Diagram): void {
  let fitScale = 1;
  const svg = canvas.querySelector("svg");
  if (svg) {
    const rect = svg.getBoundingClientRect();
    const width = rect.width || svg.viewBox.baseVal.width || 0;
    const height = rect.height || svg.viewBox.baseVal.height || 0;
    if (width > 0 && height > 0) {
      fitScale = Math.min(
        2.5,
        (viewport.clientWidth - 40) / width,
        (viewport.clientHeight - 40) / height
      );
    }
  }

  let x = 0;
  let y = 0;
  let scale = fitScale;

  const apply = () => {
    canvas.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
  };
  const clamp = (value: number) => Math.min(5, Math.max(0.1, value));
  const zoomBy = (factor: number) => {
    scale = clamp(scale * factor);
    apply();
  };

  apply();

  viewport.addEventListener("wheel", (e) => {
    e.preventDefault();
    e.stopPropagation();
    // Zoom around the pointer
    const rect = viewport.getBoundingClientRect();
    const pointerX = e.clientX - rect.left;
    const pointerY = e.clientY - rect.top;
    const newScale = clamp(scale * (e.deltaY < 0 ? 1.1 : 0.9));
    const ratio = newScale / scale;
    x = pointerX - ratio * (pointerX - x);
    y = pointerY - ratio * (pointerY - y);
    scale = newScale;
    apply();
  }, { passive: false, capture: true });

  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  viewport.addEventListener("pointerdown", (e) => {
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    viewport.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  viewport.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    x += e.clientX - lastX;
    y += e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    apply();
  });
  const stop = () => { dragging = false; };
  viewport.addEventListener("pointerup", stop);
  viewport.addEventListener("pointercancel", stop);

  zoomIn.addEventListener("click", () => zoomBy(1.2));
  zoomOut.addEventListener("click", () => zoomBy(1 / 1.2));
  reset.addEventListener("click", () => {
    x = 0;
    y = 0;
    scale = fitScale;
    apply();
  });
}

function showError(target: HTMLElement, message: string, copy: (text: string) => void): void {
  target.innerHTML = `
    <div class="mermaid-error-block">
      <div class="mermaid-error-header">
        <span class="mermaid-error-icon">\u26A0</span>
        <span class="mermaid-error-title">Diagram failed to render</span>
        <button class="mermaid-error-copy-btn">Copy error</button>
      </div>
      <pre class="mermaid-error-detail"></pre>
    </div>`;
  target.querySelector(".mermaid-error-detail")!.textContent = message;

  const button = target.querySelector(".mermaid-error-copy-btn")!;
  button.addEventListener("click", () => {
    copy(message);
    button.textContent = "Copied!";
    setTimeout(() => { button.textContent = "Copy error"; }, 2000);
  });
}

/** Mermaid throws strings, errors, and parser results like { str, hash }. */
function errorMessage(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  if (err && typeof err === "object") {
    const { str, hash, message } = err as any;
    if (typeof str === "string") {
      return hash ? `${str} (line ${hash.loc?.first_line ?? ""}, token: ${hash.token ?? ""})` : str;
    }
    if (typeof message === "string") return message;
    try {
      return JSON.stringify(err, null, 2);
    } catch {
      // Circular
    }
  }
  return String(err);
}
