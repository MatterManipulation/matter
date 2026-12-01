/** A `SKILL.md` split into its front matter, between the `---` lines it starts
 * with, and its body: what the build checks and what Matter serves agents
 * read the same text. Its lines may end in CRLF, as a Windows checkout leaves
 * them. Without front matter, all of it is the body. */
export function skillFile(text: string): { front: string; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
  if (!match) return { front: "", body: text };
  return { front: match[1] ?? "", body: text.slice(match[0].length) };
}
