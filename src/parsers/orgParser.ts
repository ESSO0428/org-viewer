import { unified } from "unified";
import uniorgParse from "uniorg-parse";
import uniorgMetadata from "./orgMetadata";
import uniorg2rehype from "uniorg-rehype";
import rehypeRaw from "rehype-raw";
import rehypeSlug from "rehype-slug";
import rehypeStringify from "rehype-stringify";
import { sourceLines } from "./sourceLines";
import type { Root, RootContent } from "hast";

// Node types that uniorg-rehype may leave unconverted in the hast tree.
// rehype-raw needs to be told to pass these through instead of crashing.
const passthroughNodeTypes = [
  "export-snippet",
  "export-block",
  "inline-src-block",
  "statistics-cookie",
  "diary-sexp",
  "citation",
  "citation-reference",
  "citation-common-prefix",
  "citation-common-suffix",
  "citation-prefix",
  "citation-suffix",
  "citation-key",
];

/**
 * Rehype plugin that removes unknown node types from the tree
 * so that rehype-stringify doesn't choke on them.
 */
function rehypeCleanUnknownNodes() {
  const knownTypes = new Set([
    "root",
    "element",
    "text",
    "comment",
    "doctype",
    "raw",
  ]);

  function clean(node: any): any {
    if (!node) return node;
    if (node.children) {
      node.children = node.children
        .map((child: any) => {
          if (!knownTypes.has(child.type)) {
            // Convert unknown nodes: if they have a value, make them text nodes
            if (typeof child.value === "string") {
              return { type: "text" as const, value: child.value };
            }
            // If they have children, splice the children in
            if (child.children) {
              return child.children.map(clean);
            }
            return null;
          }
          return clean(child);
        })
        .flat()
        .filter(Boolean);
    }
    return node;
  }

  return (tree: Root) => {
    clean(tree);
  };
}

const processor = unified()
  .use(uniorgParse, { useSubSuperscripts: false, trackPosition: true })
  .use(uniorgMetadata)
  .use(sourceLines)
  .use(uniorg2rehype)
  .use(rehypeRaw, { passThrough: passthroughNodeTypes })
  .use(rehypeCleanUnknownNodes)
  .use(rehypeSlug)
  .use(rehypeStringify, { allowDangerousHtml: true });

/**
 * If the org text starts with YAML frontmatter (---\n...\n---),
 * wrap it in a #+BEGIN_SRC yaml block so the parser renders it
 * as a syntax-highlighted code block instead of garbled text.
 */
function wrapYamlFrontmatter(text: string): string {
  if (!text.startsWith("---\n") && !text.startsWith("---\r\n")) {
    return text;
  }
  // Find the closing --- (must be on its own line)
  const endMatch = text.match(/\r?\n---\s*(\r?\n|$)/);
  if (!endMatch || endMatch.index === undefined) {
    return text;
  }
  const endPos = endMatch.index + endMatch[0].length;
  const yamlContent = text.slice(4, endMatch.index); // skip opening ---\n
  const rest = text.slice(endPos);
  return `#+BEGIN_SRC yaml\n${yamlContent}\n#+END_SRC\n${rest}`;
}

/**
 * Parse Org-mode text and return an HTML string.
 */
export async function orgToHtml(orgText: string): Promise<string> {
  try {
    // uniorg doesn't recognize multi-line math with Windows line endings
    const text = orgText.replace(/\r\n/g, "\n");
    const result = await processor.process(wrapYamlFrontmatter(text));
    return String(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return `<div class="parse-error">
      <h3>Org Preview Error</h3>
      <pre>${escapeHtml(message)}</pre>
    </div>`;
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
