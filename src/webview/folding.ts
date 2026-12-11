/**
 * Controls that collapse and expand sections by heading level.
 */

interface Section {
  el: HTMLElement;
  level: number;
  collapsed: boolean;
  /** Not inside a collapsed section */
  visible: boolean;
}

const EXPAND_ALL = "all";
const CUSTOM = "custom";

export function setCollapsed(section: Element, collapsed: boolean): void {
  section.classList.toggle("is-collapsed", collapsed);
  section.querySelector(":scope > .section-body")?.classList.toggle("collapsed", collapsed);
  const toggle = section.querySelector(":scope > .section-heading > .section-toggle");
  if (toggle) toggle.textContent = collapsed ? "▶" : "▼";
}

/**
 * Create the controls. Changes to sections are passed to `fold`, which has to
 * run them, so that it can do things before and after.
 */
export function createFoldControls(fold: (change: () => void) => void): HTMLElement {
  const controls = document.createElement("div");
  controls.className = "toc-fold-controls";

  const button = (className: string, text: string, title: string, change: () => void) => {
    const el = document.createElement("button");
    el.className = `toc-fold-btn ${className}`;
    el.textContent = text;
    el.title = title;
    el.setAttribute("aria-label", title);
    el.addEventListener("click", () => fold(change));
    return el;
  };

  const select = document.createElement("select");
  select.className = "toc-fold-level";
  select.title = "Heading levels to show";
  select.setAttribute("aria-label", select.title);
  select.addEventListener("change", () => {
    const level = select.value === EXPAND_ALL ? Infinity : Number(select.value);
    fold(() => showLevels(level));
  });

  controls.append(
    button("toc-fold-less", "−", "Collapse the deepest level", collapseDeepest),
    select,
    button("toc-fold-more", "+", "Expand the next level", expandNext)
  );
  return controls;
}

/** Update the controls after sections have changed. */
export function updateFoldControls(): void {
  const select = document.querySelector<HTMLSelectElement>(".toc-fold-level");
  const less = document.querySelector<HTMLButtonElement>(".toc-fold-less");
  const more = document.querySelector<HTMLButtonElement>(".toc-fold-more");
  if (!select || !less || !more) return;

  const sections = getSections();
  const levels = [...new Set(sections.map(({ level }) => level))].sort((a, b) => a - b);
  const current = currentLevel(sections, levels);

  const option = (value: string, text: string) => new Option(text, value);
  const custom = option(CUSTOM, "Custom");
  custom.hidden = true;
  select.replaceChildren(
    custom,
    ...levels.map((level, i) => option(String(level), i === 0 ? "Collapse all" : `Level ${level}`)),
    option(EXPAND_ALL, "Expand all")
  );
  select.value = current;
  select.disabled = sections.length === 0;
  less.disabled = !sections.some(({ visible, collapsed }) => visible && !collapsed);
  more.disabled = !sections.some(({ collapsed }) => collapsed);
}

function getSections(): Section[] {
  return Array.from(document.querySelectorAll<HTMLElement>(".doc-preview .doc-section"))
    .filter((el) => el.querySelector(":scope > .section-body")?.hasChildNodes())
    .map((el) => ({
      el,
      level: Number(/org-level-([0-9])/.exec(el.className)?.[1]),
      collapsed: el.classList.contains("is-collapsed"),
      visible: !el.parentElement?.closest(".is-collapsed"),
    }));
}

/** The level that looks like the current state of the document. */
function currentLevel(sections: Section[], levels: number[]): string {
  const visible = sections.filter((section) => section.visible);
  const matches = (max: number) =>
    visible.every(({ level, collapsed }) => collapsed === level >= max);

  if (matches(Infinity)) return EXPAND_ALL;
  return String(levels.find(matches) ?? CUSTOM);
}

/** Show headings up to a level, collapsing the sections from there on. */
function showLevels(max: number): void {
  for (const { el, level } of getSections()) setCollapsed(el, level >= max);
}

function collapseDeepest(): void {
  const sections = getSections();
  const expanded = sections.filter(({ visible, collapsed }) => visible && !collapsed);
  const deepest = Math.max(...expanded.map(({ level }) => level));
  for (const { el, level } of sections) {
    if (level === deepest) setCollapsed(el, true);
  }
}

function expandNext(): void {
  const sections = getSections();
  const collapsed = sections.filter((section) => section.collapsed);
  const shallowest = Math.min(...collapsed.map(({ level }) => level));
  for (const { el, level } of sections) {
    if (level === shallowest) setCollapsed(el, false);
  }
}
