// Every docs page's Markdown, in reading order, in one file.
import type { APIRoute } from "astro";
import { docsPages } from "../lib/docs-pages.ts";
import { pageText } from "../lib/page-markdown.ts";

export const GET: APIRoute = async () => {
  const texts = await Promise.all((await docsPages()).map(pageText));
  return new Response(texts.join("\n---\n\n"), {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
};
