import * as vscode from "vscode";

export interface Link {
  path: string;
  /** Heading to scroll to: an ID, or `*Title` in Org links */
  fragment: string;
  /** One-based */
  line?: number;
}

/**
 * Parse a link to a file, like `other.md#heading` and `src/a.ts:10` in both
 * formats, or `file:other.org::*Heading` in Org.
 */
export function parseLink(href: string): Link {
  let path = href.replace(/^file:(\/\/)?/i, "");
  let fragment = "";
  let line: string | undefined;

  const orgSearch = path.indexOf("::");
  const hash = path.indexOf("#");
  if (orgSearch >= 0) {
    fragment = decode(path.slice(orgSearch + 2)).replace(/^#/, "");
    path = path.slice(0, orgSearch);
    line = /^(\d+)$/.exec(fragment)?.[1];
  } else if (hash >= 0) {
    fragment = decode(path.slice(hash + 1));
    path = path.slice(0, hash);
    line = /^L(\d+)$/.exec(fragment)?.[1];
  }

  path = decode(path.replace(/\?.*$/, "")).replace(/\\/g, "/");
  const suffix = /:(\d+)$/.exec(path);
  if (suffix) {
    line ??= suffix[1];
    path = path.slice(0, suffix.index);
  }

  return {
    path,
    fragment: line ? "" : fragment,
    line: line ? Number(line) : undefined,
  };
}

/** Find the file a link in a document refers to. */
export async function findLinkedFile(
  path: string,
  document: vscode.Uri
): Promise<vscode.Uri | null> {
  const folders = vscode.workspace.workspaceFolders ?? [];
  const inFolders = folders.map((folder) => vscode.Uri.joinPath(folder.uri, path));

  let candidates: vscode.Uri[];
  if (/^\/?[a-z]:\//i.test(path)) {
    candidates = [vscode.Uri.file(path)];
  } else if (path.startsWith("/")) {
    candidates = [...inFolders, vscode.Uri.file(path)];
  } else {
    candidates = [vscode.Uri.joinPath(document, "..", path), ...inFolders];
  }

  for (const uri of candidates) {
    for (const extension of ["", ".md", ".org"]) {
      const file = uri.with({ path: uri.path + extension });
      if (await isFile(file)) return file;
    }
  }

  // Files are often mentioned without their directory
  const [match] = await vscode.workspace.findFiles(`**/${path}`, "**/node_modules/**", 1);
  return match ?? null;
}

async function isFile(uri: vscode.Uri): Promise<boolean> {
  try {
    const { type } = await vscode.workspace.fs.stat(uri);
    return (type & vscode.FileType.File) !== 0;
  } catch {
    return false;
  }
}

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}
