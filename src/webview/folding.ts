/**
 * Controls that collapse and expand sections by heading level, either in the
 * whole document or in one section.
 */

interface Section {
  el: HTMLElement;
  level: number;
  collapsed: boolean;
  /** Not inside a collapsed section */
  visible: boolean;
}

interface FoldControls {
  root: HTMLElement;
  /** The section the controls act on, or undefined for the whole document */
  scope?: () => HTMLElement | null;
}

/**
 * Runs a change to sections. In a section, it's given that section, so that
 * it can keep it in view.
 */
export type Fold = (change: () => void, section: HTMLElement | null) => void;

const EXPAND_ALL = "all";
const CUSTOM = "custom";

let instances: FoldControls[] = [];

export function setCollapsed(section: Element, collapsed: boolean): void {
  section.classList.toggle("is-collapsed", collapsed);
  section.querySelector(":scope > .section-body")?.classList.toggle("collapsed", collapsed);
  const toggle = section.querySelector(":scope > .section-heading > .section-toggle");
  if (toggle) toggle.textContent = collapsed ? "▶" : "▼";
}

/**
 * Create controls for the whole document, or for the section `scope` returns.
 */
export function createFoldControls(
  className: string,
  fold: Fold,
  scope?: () => HTMLElement | null
): HTMLElement {
  const root = document.createElement("div");
  root.className = `fold-controls ${className}`;
  const where = scope ? " in this section" : "";

  const run = (change: (sections: Section[]) => void) => {
    const section = scope ? scope() : null;
    if (scope && !section) return;
    fold(() => change(getSections(section)), section);
  };

  const button = (className: string, text: string, title: string, change: (s: Section[]) => void) => {
    const el = document.createElement("button");
    el.className = `fold-btn ${className}`;
    el.textContent = text;
    el.title = title + where;
    el.setAttribute("aria-label", el.title);
    el.addEventListener("click", () => run(change));
    return el;
  };

  const select = document.createElement("select");
  select.className = "fold-level";
  select.title = "Heading levels to show" + where;
  select.setAttribute("aria-label", select.title);
  select.addEventListener("change", () => {
    const max = select.value === EXPAND_ALL ? Infinity : Number(select.value);
    run((sections) => {
      for (const { el, level } of sections) setCollapsed(el, level >= max);
    });
  });

  root.append(
    button("fold-less", "−", "Collapse the deepest level", collapseDeepest),
    select,
    button("fold-more", "+", "Expand the next level", expandNext)
  );
  instances.push({ root, scope });
  return root;
}

/** Update all controls after sections, or the current section, changed. */
export function updateFoldControls(): void {
  instances = instances.filter(({ root }) => root.isConnected);
  for (const { root, scope } of instances) {
    const select = root.querySelector<HTMLSelectElement>(".fold-level")!;
    const less = root.querySelector<HTMLButtonElement>(".fold-less")!;
    const more = root.querySelector<HTMLButtonElement>(".fold-more")!;

    const section = scope ? scope() : null;
    const sections = scope && !section ? [] : getSections(section);
    const levels = [...new Set(sections.map(({ level }) => level))].sort((a, b) => a - b);

    const option = (value: string, text: string) => new Option(text, value);
    const custom = option(CUSTOM, "Custom");
    custom.hidden = true;
    select.replaceChildren(
      custom,
      ...levels.map((level, i) => option(String(level), i === 0 ? "Collapse all" : `Level ${level}`)),
      option(EXPAND_ALL, "Expand all")
    );
    select.value = currentLevel(sections, levels);
    select.disabled = sections.length === 0;
    less.disabled = !sections.some(({ visible, collapsed }) => visible && !collapsed);
    more.disabled = !sections.some(({ collapsed }) => collapsed);
  }
}

/** Sections that have content, in a section (itself included) or everywhere. */
function getSections(scope: HTMLElement | null): Section[] {
  const all = scope
    ? [scope, ...scope.querySelectorAll<HTMLElement>(".doc-section")]
    : Array.from(document.querySelectorAll<HTMLElement>(".doc-preview .doc-section"));
  return all
    .filter((el) => el.querySelector(":scope > .section-body")?.hasChildNodes())
    .map((el) => ({
      el,
      level: Number(/org-level-([0-9])/.exec(el.className)?.[1]),
      collapsed: el.classList.contains("is-collapsed"),
      visible: !el.parentElement?.closest(".is-collapsed"),
    }));
}

/** The level that looks like the current state of the sections. */
function currentLevel(sections: Section[], levels: number[]): string {
  const visible = sections.filter((section) => section.visible);
  const matches = (max: number) =>
    visible.every(({ level, collapsed }) => collapsed === level >= max);

  if (matches(Infinity)) return EXPAND_ALL;
  return String(levels.find(matches) ?? CUSTOM);
}

function collapseDeepest(sections: Section[]): void {
  const expanded = sections.filter(({ visible, collapsed }) => visible && !collapsed);
  const deepest = Math.max(...expanded.map(({ level }) => level));
  for (const { el, level } of sections) {
    if (level === deepest) setCollapsed(el, true);
  }
}

function expandNext(sections: Section[]): void {
  const collapsed = sections.filter((section) => section.collapsed);
  const shallowest = Math.min(...collapsed.map(({ level }) => level));
  for (const { el, level } of sections) {
    if (level === shallowest) setCollapsed(el, false);
  }
}
