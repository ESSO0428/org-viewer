import * as vscode from "vscode";
import { referenceOffset, scrollToReference } from "./scrollMath";

export function isScrollSyncEnabled(): boolean {
  return vscode.workspace.getConfiguration("orgViewerCommunity").get("scrollSync", true);
}

/** The line at the reference point of an editor's viewport. */
export function getEditorLine(editor: vscode.TextEditor): number {
  const lines = visibleLines(editor);
  if (lines.length === 0) return 0;

  const maxScroll = editor.document.lineCount - lines.length;
  const offset = referenceOffset(lines[0], lines.length, maxScroll);
  return lines[Math.min(Math.floor(offset), lines.length - 1)];
}

/** Scroll an editor to put a line at the reference point of its viewport. */
export function scrollEditorToLine(editor: vscode.TextEditor, line: number): void {
  const count = visibleLines(editor).length;
  const maxScroll = editor.document.lineCount - count;
  // Reveal by the center, since AtTop leaves room for VS Code's sticky scroll
  const center = Math.round(scrollToReference(line, count, maxScroll) + count / 2);
  editor.revealRange(
    new vscode.Range(center, 0, center, 0),
    vscode.TextEditorRevealType.InCenter
  );
}

/** Visible line numbers. Folded regions split the visible ranges. */
function visibleLines(editor: vscode.TextEditor): number[] {
  const lines: number[] = [];
  for (const { start, end } of editor.visibleRanges) {
    for (let line = start.line; line <= end.line; line++) lines.push(line);
  }
  return lines;
}
