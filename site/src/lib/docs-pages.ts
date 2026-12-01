import { getCollection } from "astro:content";
import { NAV, type NavEntry } from "./nav.ts";

/** A docs page as the navigation and every page's frame know it. */
export interface DocsPage {
  url: string;
  title: string;
  summary: string;
  section: string;
  source:
    | { kind: "written"; id: string }
    | { kind: "repo"; id: string }
    | { kind: "drawn"; path: string };
}

const describe = (entry: NavEntry): string =>
  typeof entry === "string" ? entry : "repo" in entry ? entry.repo : entry.drawn;

let pages: Promise<readonly DocsPage[]> | undefined;

/** Every docs page in the navigation's order. A page listed but not written,
 * or written but not listed, fails the build: the navigation is the one list. */
export function docsPages(): Promise<readonly DocsPage[]> {
  pages ??= (async () => {
    const written = new Map((await getCollection("docs")).map((entry) => [entry.id, entry]));
    const repo = new Set((await getCollection("repo")).map((entry) => entry.id));
    const listed = NAV.flatMap(({ title: section, pages }) =>
      pages.map((entry): DocsPage => {
        if (typeof entry === "string") {
          const page = written.get(entry);
          if (!page) throw new Error(`The docs navigation lists ${entry}, which isn't written`);
          return {
            url: `/docs/${entry}`,
            title: page.data.title,
            summary: page.data.summary,
            section,
            source: { kind: "written", id: entry },
          };
        }
        if ("repo" in entry) {
          if (!repo.has(entry.repo))
            throw new Error(`The docs navigation lists ${entry.repo}, which Matter's docs lack`);
          return {
            url: `/docs/${entry.repo}`,
            title: entry.title,
            summary: entry.summary,
            section,
            source: { kind: "repo", id: entry.repo },
          };
        }
        return {
          url: `/docs/${entry.drawn}`,
          title: entry.title,
          summary: entry.summary,
          section,
          source: { kind: "drawn", path: entry.drawn },
        };
      }),
    );
    const named = new Set(NAV.flatMap(({ pages }) => pages.map(describe)));
    const unlisted = [...written.keys(), ...repo].filter((id) => !named.has(id));
    if (unlisted.length)
      throw new Error(`Docs pages missing from the navigation: ${unlisted.join(", ")}`);
    return listed;
  })();
  return pages;
}

/** The page at `url`, with the ones before and after it in reading order. */
export async function pageAt(url: string) {
  const all = await docsPages();
  const index = all.findIndex((page) => page.url === url);
  const page = all[index];
  if (!page) throw new Error(`No docs page at ${url}`);
  return { page, previous: all[index - 1], next: all[index + 1], all };
}
