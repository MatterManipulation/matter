import { isValidElement, type ReactNode } from "react";
import Markdown from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { remarkCodeBlockAlone, splitBlocks } from "./blocks.ts";
import { remarkMatter } from "./syntax.ts";

// A line break in what an agent writes is one. Matter reads a callout's
// marker before line breaks: drawing and reading use this same parser.
export const REMARK = [remarkGfm, remarkMath, remarkCodeBlockAlone, remarkMatter, remarkBreaks];

/** Read the parsed text without mounting a conversation or any of its folds.
 * Inline nodes concatenate: a word may cross an emphasis or link boundary. */
function words(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(words).join("");
  if (
    !isValidElement<{
      children?: ReactNode;
      alt?: string;
      className?: string;
      "data-callout"?: string;
    }>(node)
  )
    return "";
  const { children, alt, className } = node.props;
  if (node.type === "img") return alt ?? "";
  const callout = node.props["data-callout"];
  const language = className?.match(/language-(\S+)/)?.[1];
  const text = `${callout ? `${callout}\n` : ""}${language ? `${language}\n` : ""}${words(children)}`;
  return node.type === "pre" ? `${text}\n` : text;
}

export function markdownWords(text: string): string {
  return splitBlocks(text)
    .map((block) => words(Markdown({ children: block.text, remarkPlugins: REMARK })))
    .join("\n");
}
