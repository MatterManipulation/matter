import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";
import { z } from "astro/zod";
import { REPO_DOCS, repoPage } from "./lib/repo-links.ts";

/** The site's own pages: `src/content/docs/<section>/<page>.md(x)`, each with
 * its title and the one line that sums it up (under the title, in search
 * results and in `llms.txt`). */
const docs = defineCollection({
  loader: glob({ pattern: "**/*.{md,mdx}", base: "./src/content/docs" }),
  schema: z.strictObject({
    title: z.string().min(1),
    summary: z.string().min(1),
  }),
});

/** Matter's own docs, rendered as they are, each named by its path under
 * `docs/` (`architecture`, `architecture/home`): they carry no front matter,
 * so their titles and summaries are the nav's (src/lib/nav.ts). */
const repo = defineCollection({
  loader: glob({
    pattern: REPO_DOCS.map((pattern) => `docs/${pattern}`),
    base: "..",
    generateId: ({ entry }) => repoPage(entry.replace(/^docs\//, "")) ?? entry,
  }),
});

export const collections = { docs, repo };
