import { getCollection } from "astro:content";
import type { DocsPage } from "./docs-pages.ts";
import { DRAWN } from "./reference.ts";
import { rewriteRepoLinks } from "./repo-links.ts";

/** A docs page as Markdown: its title and summary, then its body as written,
 * or, for a page the site draws from Matter's code, the same facts as text. */
export async function pageText(page: DocsPage): Promise<string> {
  const { source } = page;
  let body: string;
  if (source.kind === "drawn") {
    const draw = DRAWN[source.path];
    if (!draw) throw new Error(`No Markdown for the drawn page ${source.path}`);
    body = draw();
  } else {
    const entries = await getCollection(source.kind === "written" ? "docs" : "repo");
    body = entries.find((entry) => entry.id === source.id)?.body ?? "";
    if (source.kind === "repo") body = rewriteRepoLinks(body, `${source.id}.md`);
  }
  // Matter's own docs open with their title, which the page already has.
  const text = body.trimStart().replace(/^# .*\n/, "");
  return `# ${page.title}\n\n${page.summary}\n\n${text.trim()}\n`;
}
