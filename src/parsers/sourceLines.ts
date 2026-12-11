// Block nodes of the Markdown (mdast) and Org (uniorg) syntax trees
const BLOCK_TYPES = new Set([
  // Both
  "paragraph", "table",
  // Markdown
  "heading", "listItem", "tableRow", "code", "math", "blockquote", "thematicBreak",
  // Org
  "headline", "list-item", "table-row", "src-block", "example-block",
  "quote-block", "verse-block", "center-block", "special-block", "fixed-width",
  "horizontal-rule", "latex-environment",
]);

/**
 * Plugin for both parsers that adds a `data-line` attribute with the
 * (zero-based) source line to block elements, for scroll sync.
 */
export function sourceLines() {
  return (tree: any) => visit(tree);
}

function visit(node: any): void {
  if (node.position && BLOCK_TYPES.has(node.type)) {
    const data = (node.data ??= {});
    data.hProperties = {
      ...data.hProperties,
      dataLine: node.position.start.line - 1,
    };
  }
  node.children?.forEach(visit);
}
