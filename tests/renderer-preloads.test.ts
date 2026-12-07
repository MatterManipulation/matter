import { existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, test } from "vitest";

// jsdom has no bundled declarations; only this HTML-parser boundary is needed.
const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (html: string) => { window: Pick<Window, "document" | "close"> };
};

async function emittedImports(root: string) {
  const { metafile } = await build({
    entryPoints: (await readdir(root, { recursive: true }))
      .filter((file) => file.endsWith(".js"))
      .map((file) => join(root, file)),
    outdir: join(root, "probe"),
    format: "esm",
    bundle: true,
    external: ["*"],
    write: false,
    metafile: true,
    logLevel: "silent",
  });
  const modules = new Map<string, (typeof metafile.outputs)[string]["imports"]>();
  for (const output of Object.values(metafile.outputs))
    if (output.entryPoint) modules.set(resolve(output.entryPoint), output.imports);
  return (url: string) => {
    const file = join(root, url);
    const imports = modules.get(file) ?? modules.get(`${file}.js`);
    if (!imports) throw new Error(`No emitted module for ${url}`);
    return imports;
  };
}

const builtTest = test.skipIf(!existsSync(resolve("dist/renderer/index.html")));

builtTest(
  "the built page preloads exactly its startup modules, leaving later imports lazy",
  async () => {
    const root = resolve("dist/renderer");
    const dom = new JSDOM(await readFile(join(root, "index.html"), "utf8"));
    const document = dom.window.document;
    try {
      const base = "https://matter.invalid/";
      const preloads = [...document.querySelectorAll('link[rel="modulepreload"]')].map(
        (link) => new URL(link.getAttribute("href") ?? "", base).pathname,
      );
      expect(preloads.length).toBeGreaterThan(0);
      const imports = JSON.parse(
        document.querySelector('script[type="importmap"]')?.textContent ?? "",
      ).imports as Record<string, string>;
      const resolveImport = (name: string, from: string) => {
        const prefix = Object.keys(imports).find(
          (key) => key.endsWith("/") && name.startsWith(key),
        );
        return new URL(
          imports[name] ?? (prefix ? imports[prefix] + name.slice(prefix.length) : name),
          new URL(from, base),
        ).pathname;
      };
      const module = await emittedImports(root);
      const entry = new URL(
        document.querySelector('script[type="module"]')?.getAttribute("src") ?? "",
        base,
      ).pathname;
      const application = module(entry)
        .filter((edge) => edge.kind === "dynamic-import")
        .map((edge) => resolveImport(edge.path, entry));
      // What reads the door's frames, then the app.
      expect(application).toHaveLength(2);
      const closure = new Set<string>();
      const visit = (url: string) => {
        if (closure.has(url)) return;
        closure.add(url);
        for (const edge of module(url)) {
          if (edge.kind === "import-statement") visit(resolveImport(edge.path, url));
        }
      };
      visit(entry);
      for (const url of application) visit(url);
      expect([...preloads].sort()).toEqual([...closure].sort());
      // Guard against vendor chunk fragmentation regressing cold-load HTTP/1.1 round trips.
      expect(preloads.length).toBeLessThanOrEqual(48);
      const later = [...closure]
        .flatMap((url) =>
          module(url)
            .filter((edge) => edge.kind === "dynamic-import")
            .map((edge) => resolveImport(edge.path, url)),
        )
        .filter((url) => !closure.has(url));
      expect(later.length).toBeGreaterThan(0);
      expect(preloads.some((url) => later.includes(url))).toBe(false);
    } finally {
      dom.window.close();
    }
  },
);

// The release's raw JavaScript, measured before the Effect wave. This guard
// reads a build when present; an ordinary source-only test run needs none.
builtTest("startup JavaScript stays within the first-chunk and shared byte budgets", async () => {
  const root = resolve("dist/renderer");
  const dom = new JSDOM(await readFile(join(root, "index.html"), "utf8"));
  try {
    const document = dom.window.document;
    const imports = JSON.parse(
      document.querySelector('script[type="importmap"]')?.textContent ?? "",
    ).imports as Record<string, string>;
    const base = "https://matter.invalid/";
    const locate = (name: string, from: string) => {
      const prefix = Object.keys(imports)
        .filter((key) => key.endsWith("/") && name.startsWith(key))
        .sort((a, b) => b.length - a.length)[0];
      const url = new URL(
        imports[name] ?? (prefix ? imports[prefix] + name.slice(prefix.length) : name),
        new URL(from, base),
      ).pathname;
      return url.endsWith(".js") ? url : `${url}.js`;
    };
    const module = await emittedImports(root);
    const entry = locate(
      document.querySelector('script[type="module"]')?.getAttribute("src") ?? "",
      "/index.html",
    );
    const application = module(entry)
      .filter((edge) => edge.kind === "dynamic-import" && /app-start-.*\.js$/.test(edge.path))
      .map((edge) => locate(edge.path, entry));
    expect(application).toHaveLength(1);
    const closure = new Set<string>();
    const visit = (url: string) => {
      if (closure.has(url)) return;
      closure.add(url);
      for (const edge of module(url))
        if (edge.kind === "import-statement") visit(locate(edge.path, url));
    };
    visit(entry);
    for (const url of application) visit(url);
    const sizes = await Promise.all(
      [...closure].map(async (url) => ({
        file: url.slice(1),
        bytes: (await stat(join(root, url.endsWith(".js") ? url : `${url}.js`))).size,
      })),
    );
    const baseline = JSON.parse(
      await readFile(resolve("tests/fixtures/startup-release.json"), "utf8"),
    ) as { shared: Record<string, number> };
    const shared = sizes.filter(({ file }) => file.startsWith("vendor/"));
    const bytes = shared.reduce((sum, file) => sum + file.bytes, 0);
    const first = sizes.find(({ file }) => file === application[0]?.slice(1))?.bytes;
    const growers = shared
      .map(({ file, bytes }) => ({ file, bytes, growth: bytes - (baseline.shared[file] ?? 0) }))
      .sort((a, b) => b.growth - a.growth)
      .slice(0, 10);
    // Tightened from 1,000,000 after lazy-loading Settings, Marketplace, and Onboarding
    // (~523 KB first chunk). Guards against pulling heavy non-startup panels back in.
    const firstCap = 650_000;
    const release = 1_759_933;
    const growthCap = 500_000;
    const sharedCap = release + growthCap;
    const detail = `First chunk: ${first} B / ${firstCap} B; shared startup: ${bytes} B / ${sharedCap} B (release ${release} B + ${growthCap} B). Largest file growth since release (new chunks count as additions):\n${growers.map((file) => `${file.file}: ${file.bytes} B (${file.growth >= 0 ? "+" : ""}${file.growth} B)`).join("\n")}`;
    expect.soft(first, detail).toBeLessThanOrEqual(firstCap);
    expect(bytes, detail).toBeLessThanOrEqual(sharedCap);
  } finally {
    dom.window.close();
  }
});
