/** A `SKILL.md` split into its front matter, between the `---` lines it starts
 * with, and its body: what the build checks and what Matter serves agents
 * read the same text. Its lines may end in CRLF, as a Windows checkout leaves
 * them. Without front matter, all of it is the body. */
export function skillFile(text: string): { front: string; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
  if (!match) return { front: "", body: text };
  return { front: match[1] ?? "", body: text.slice(match[0].length) };
}

/** One line's value in a skill's front matter (`name`, `description`), its
 * quotes taken off; none where the line is missing or empty. */
export const frontField = (front: string, key: string): string | undefined =>
  new RegExp(`^${key}:[ \\t]*(.+)$`, "m")
    .exec(front)?.[1]
    ?.trim()
    .replace(/^(["'])(.*)\1$/, "$2") || undefined;

/** A skill's name as a person reads it, from its folder's name: hyphens
 * become spaces and its first letter a capital (`weekly-report` reads
 * "Weekly report"). */
export const skillTitle = (name: string): string =>
  name.charAt(0).toUpperCase() + name.slice(1).replaceAll("-", " ");
