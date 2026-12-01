// Every docs page as Markdown, for agents and for "Copy page".
import type { APIRoute } from "astro";
import { type DocsPage, docsPages } from "../../lib/docs-pages.ts";
import { pageText } from "../../lib/page-markdown.ts";

export async function getStaticPaths() {
  return (await docsPages()).map((page) => ({
    params: { slug: page.url.slice("/docs/".length) },
    props: { page },
  }));
}

export const GET: APIRoute = async ({ props }) =>
  new Response(await pageText((props as { page: DocsPage }).page), {
    headers: { "Content-Type": "text/markdown; charset=utf-8" },
  });
