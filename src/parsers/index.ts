import { orgToHtml } from "./orgParser";
import { mdToHtml } from "./mdParser";

export type Format = "org" | "markdown";

/**
 * The format to preview a document as, or null if it can't be previewed.
 *
 * VS Code gives some Markdown files a language of their own, like SKILL.md,
 * so the file extension counts too.
 */
export function getFormat(document: { languageId: string; fileName: string }): Format | null {
  const { languageId, fileName } = document;
  if (languageId === "org" || languageId === "markdown") return languageId;
  if (/\.org$/i.test(fileName)) return "org";
  if (/\.(md|markdown)$/i.test(fileName)) return "markdown";
  return null;
}

/**
 * Parse document text to HTML, dispatching to the correct parser.
 */
export function parseToHtml(text: string, format: Format): Promise<string> {
  switch (format) {
    case "org":
      return orgToHtml(text);
    case "markdown":
      return mdToHtml(text);
  }
}
