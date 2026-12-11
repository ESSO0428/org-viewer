import type { Processor } from "unified";
import type { Code, Construct, Extension, Token } from "micromark-util-types";
import { math } from "micromark-extension-math";
import { mathFromMarkdown } from "mdast-util-math";

const DOLLAR = 36;

/**
 * `$...$` follows Pandoc's rules so that prose like "$5 and $10" stays text:
 * no whitespace just inside the dollars, no digit right after the closing one.
 */
function isInlineMath(raw: string, next: Code): boolean {
  if (raw.startsWith("$$")) return true;
  const nextIsDigit = next !== null && next >= 48 && next <= 57;
  return !nextIsDigit && /^\$\S(?:[\s\S]*\S)?\$$/.test(raw);
}

/**
 * A `$$` block needs both fences alone on their lines. Otherwise
 * `$$\begin{aligned} ... \end{aligned}$$`, or a `$$` still being typed, would
 * be an unclosed block that swallows the rest of the document. Rejected blocks
 * are retried as paragraph text, where `$$...$$` can still match.
 */
function isMathBlock(raw: string): boolean {
  return /^\$\$+[ \t]*(?=[\r\n])(?:(?!\$\$)[\s\S])*[\r\n][ \t]*\$\$+[ \t]*$/.test(raw);
}

/** Make a construct fail (and backtrack) when its matched source is invalid. */
function guard(
  construct: Construct,
  isValid: (raw: string, next: Code) => boolean
): Construct {
  return {
    ...construct,
    tokenize(effects, ok, nok) {
      const accept = (code: Code) => {
        // When only probing whether a paragraph is interrupted, the construct
        // succeeds right after the opening fence: there is nothing to check yet.
        if (this.interrupt) return ok(code);
        const token: Token = this.events[this.events.length - 1][1];
        return isValid(this.sliceSerialize(token), code) ? ok(code) : nok(code);
      };
      return construct.tokenize.call(this, effects, accept, nok);
    },
  };
}

/**
 * Remark plugin that parses `$inline$` and `$$display$$` math into
 * `<code class="language-math math-inline|math-display">`, which the webview
 * script renders with KaTeX.
 */
export function remarkMath(this: Processor): void {
  const { flow, text } = math() as Required<Pick<Extension, "flow" | "text">>;
  const syntax: Extension = {
    flow: { [DOLLAR]: guard(flow[DOLLAR] as Construct, isMathBlock) },
    text: { [DOLLAR]: guard(text[DOLLAR] as Construct, isInlineMath) },
  };

  const fromMarkdown = mathFromMarkdown();
  const enterMathText = fromMarkdown.enter!.mathText!;
  fromMarkdown.enter!.mathText = function (token) {
    enterMathText.call(this, token);
    // `$$x$$` on one line is inline syntax, but is meant as display math.
    if (this.sliceSerialize(token).startsWith("$$")) {
      // The top of the stack is the buffer for the math's text.
      const node = this.stack[this.stack.length - 2] as any;
      node.data.hProperties.className = ["language-math", "math-display"];
    }
  };

  const data = this.data() as any;
  (data.micromarkExtensions ??= []).push(syntax);
  (data.fromMarkdownExtensions ??= []).push(fromMarkdown);
}
