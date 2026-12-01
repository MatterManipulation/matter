// The docs for agents: every page with its summary and its Markdown address.
import type { APIRoute } from "astro";
import { docsPages } from "../lib/docs-pages.ts";
import { NAV } from "../lib/nav.ts";

export const GET: APIRoute = async ({ site }) => {
  const pages = await docsPages();
  const base = site?.origin ?? "";
  const sections = NAV.map(({ title }) => {
    const lines = pages
      .filter((page) => page.section === title)
      .map((page) => `- [${page.title}](${base}${page.url}.md): ${page.summary}`);
    return `## ${title}\n\n${lines.join("\n")}`;
  });
  const text = [
    "# Matter",
    "",
    "> A desktop app you build up from quarks, small apps for whatever you need. Matter's agent builds a quark when you ask for it, and changes it when you ask again.",
    "",
    `Every page in one file: ${base}/llms-full.txt`,
    "",
    ...sections.flatMap((section) => [section, ""]),
  ].join("\n");
  return new Response(text, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
};
