import { createHash } from "node:crypto";
import {
  cpSync,
  createReadStream,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { unified } from "@astrojs/markdown-remark";
import mdx from "@astrojs/mdx";
import react from "@astrojs/react";
import type { AstroIntegration } from "astro";
import { defineConfig } from "astro/config";
import { BUILDS } from "./platform.ts";
import { docsMarkdown } from "./src/lib/markdown.ts";
import { repoLinks } from "./src/lib/repo-links.ts";

const here = import.meta.dirname;
const fonts = resolve(here, "../src/renderer/assets/fonts");
const AGENT_ICON = resolve(here, "../src/ui/AgentIcon.tsx");
const PLAIN_AGENT_ICON = "\0matter-plain-agent-icon";
const TYPES: Record<string, string> = {
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
};

/** A folder's files at `base` in the dev server, those it has. */
function serveFolder(folder: string) {
  return (
    request: { url?: string },
    response: { setHeader(name: string, value: string): void } & NodeJS.WritableStream,
    next: () => void,
  ) => {
    const name = decodeURIComponent((request.url ?? "").split("?")[0] ?? "");
    const file = join(folder, name);
    if (!file.startsWith(folder + sep) || !statSync(file, { throwIfNoEntry: false })?.isFile())
      return next();
    response.setHeader("Content-Type", TYPES[extname(file)] ?? "application/octet-stream");
    createReadStream(file).pipe(response);
  };
}

/** Matter's font files, served and shipped at `/assets/fonts/`, where the
 * site's generated faces (src/lib/appearance.ts) fetch them. */
function matterFonts(): AstroIntegration {
  return {
    name: "matter-fonts",
    hooks: {
      "astro:server:setup": ({ server }) => {
        server.middlewares.use("/assets/fonts", serveFolder(fonts));
      },
      "astro:build:done": ({ dir }) => {
        cpSync(fonts, join(fileURLToPath(dir), "assets", "fonts"), { recursive: true });
      },
    },
  };
}

/** What the Worker answers (worker.ts), while the page is worked on: every
 * build as if uploaded. The builds themselves, and Matter's marketplace, only
 * the deployed site serves. */
function workerInDev(): AstroIntegration {
  return {
    name: "matter-worker-in-dev",
    hooks: {
      "astro:server:setup": ({ server }) => {
        // Search's index, as the last `pnpm site:build` made it.
        server.middlewares.use("/pagefind", serveFolder(resolve(here, "dist/pagefind")));
        server.middlewares.use((request, response, next) => {
          const path = (request.url ?? "").split("?")[0];
          const send = (status: number, body: unknown) => {
            response.statusCode = status;
            response.setHeader("Content-Type", "application/json");
            response.end(JSON.stringify(body));
          };
          if (path === "/download/")
            return send(
              200,
              BUILDS.map((build) => build.platform),
            );
          if (path?.startsWith("/download/"))
            return send(404, "Builds come from the deployed site");
          if (path?.startsWith("/marketplace/"))
            return send(404, "The marketplace comes from the deployed site");
          return next();
        });
      },
    },
  };
}

/** Astro keeps each page's rendered Markdown in .astro/data-store.json, keyed
 * by the page's text alone. A change to what renders it, the plugins below and
 * the figures they draw, throws that away, so no page shows what the old
 * plugins made. */
function forgetStaleRenders() {
  const lib = join(here, "src/lib");
  const sources = [
    "markdown.ts",
    "figures.ts",
    "figure-shapes.ts",
    "repo-links.ts",
    ...readdirSync(join(lib, "figures"))
      .sort()
      .map((name) => join("figures", name)),
  ].map((name) => readFileSync(join(lib, name)));
  const digest = createHash("sha256").update(Buffer.concat(sources)).digest("hex");
  const kept = join(here, ".astro", "markdown-plugins.sha256");
  if (statSync(kept, { throwIfNoEntry: false }) && readFileSync(kept, "utf8") === digest) return;
  rmSync(join(here, ".astro", "data-store.json"), { force: true });
  mkdirSync(join(here, ".astro"), { recursive: true });
  writeFileSync(kept, digest);
}
forgetStaleRenders();

/** The site shows engines by their plain names, never third-party marks
 * (`src/ui/AgentIcon.tsx`). Replacing that module during the site's build
 * keeps every mark out of the built bundles without changing the app. Fails
 * the build if it never replaced anything, so a rename can't silently drop it. */
function plainAgentIcons(): AstroIntegration {
  let replaced = 0;
  return {
    name: "matter-plain-agent-icons",
    hooks: {
      "astro:config:setup": ({ updateConfig }) => {
        updateConfig({
          vite: {
            plugins: [
              {
                name: "matter-plain-agent-icons",
                enforce: "pre",
                async resolveId(source, importer, options) {
                  if (source === PLAIN_AGENT_ICON) return source;
                  const resolved = await this.resolve(source, importer, {
                    ...options,
                    skipSelf: true,
                  });
                  if (resolved?.id.split("?")[0] === AGENT_ICON) return PLAIN_AGENT_ICON;
                  return null;
                },
                load(id) {
                  if (id === PLAIN_AGENT_ICON) {
                    replaced += 1;
                    return "export function AgentIcon() { return null; }\n";
                  }
                  return null;
                },
              },
            ],
          },
        });
      },
      "astro:build:done": () => {
        if (replaced === 0)
          throw new Error(
            `plainAgentIcons replaced zero modules: check that ${AGENT_ICON} still exists and is what the site imports`,
          );
      },
    },
  };
}

// `pnpm site` to work on it, `pnpm site:build` for `site/dist`, which Cloudflare serves.
export default defineConfig({
  root: here,
  srcDir: "./src",
  outDir: "./dist",
  publicDir: "./public",
  site: "https://mattermanipulation.com",
  trailingSlash: "ignore",
  devToolbar: { enabled: false },
  // One file per page (`install.html`), which Cloudflare serves at `/docs/start/install` itself, with no redirect to a trailing slash.
  build: { format: "file" },
  integrations: [react(), mdx(), matterFonts(), workerInDev(), plainAgentIcons()],
  markdown: {
    shikiConfig: { theme: "css-variables" },
    processor: unified({ remarkPlugins: [repoLinks, docsMarkdown], smartypants: false }),
  },
  vite: { server: { fs: { allow: [resolve(here, "..")] } } },
});
