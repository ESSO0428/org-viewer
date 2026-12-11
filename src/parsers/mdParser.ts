import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkRehype from "remark-rehype";
import rehypeRaw from "rehype-raw";
import rehypeSlug from "rehype-slug";
import rehypeStringify from "rehype-stringify";
import { remarkAlerts } from "./remarkAlerts";
import { remarkMath } from "./remarkMath";
import { sourceLines } from "./sourceLines";

/**
 * Remark plugin that converts parsed YAML frontmatter nodes into
 * styled HTML code blocks so they render with syntax highlighting.
 */
function remarkRenderFrontmatter() {
  return (tree: any) => {
    for (const node of tree.children) {
      if (node.type === "yaml") {
        node.type = "html";
        node.value =
          `<div class="frontmatter"><pre><code class="language-yaml">${escapeHtml(node.value)}</code></pre></div>`;
      }
    }
  };
}

const processor = unified()
  .use(remarkParse)
  .use(remarkFrontmatter, ["yaml"])
  .use(remarkRenderFrontmatter)
  .use(remarkGfm)
  .use(remarkAlerts)
  .use(remarkMath)
  .use(sourceLines)
  .use(remarkRehype, { allowDangerousHtml: true })
  .use(rehypeRaw)
  .use(rehypeSlug)
  .use(rehypeStringify, { allowDangerousHtml: true });

/**
 * Parse Markdown text and return an HTML string.
 */
export async function mdToHtml(mdText: string): Promise<string> {
  try {
    const result = await processor.process(mdText);
    return String(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return `<div class="parse-error">
      <h3>Markdown Preview Error</h3>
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
