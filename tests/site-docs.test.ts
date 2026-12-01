// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { flow, joined, steps } from "../site/src/lib/figure-shapes.ts";
import { FIGURES } from "../site/src/lib/figures/use.ts";
import { latestOnly } from "../site/src/lib/latest-only.ts";
import { docsMarkdown } from "../site/src/lib/markdown.ts";
import { NAV } from "../site/src/lib/nav.ts";
import { repoLinks, repoPage, rewriteRepoLinks, siteLink } from "../site/src/lib/repo-links.ts";
import { MATTER_TOOL_NAMES } from "../src/sdk/matter-names.ts";

type Node = {
  type: string;
  value?: string;
  url?: string;
  alt?: string;
  lang?: string;
  meta?: string;
  children?: Node[];
  data?: { hName?: string; hProperties?: Record<string, unknown> };
};
const root = (...children: Node[]): Node => ({ type: "root", children });
const text = (value: string): Node => ({ type: "text", value });
const paragraph = (...children: Node[]): Node => ({ type: "paragraph", children });
const code = (meta: string, value: string): Node => ({ type: "code", lang: "sh", meta, value });

describe("links in Matter's own docs", () => {
  it("go to the site's page for another of Matter's docs, keeping the place", () => {
    expect(siteLink("quark-contract.md#sharing-a-quark", "architecture.md")).toBe(
      "/docs/quark-contract#sharing-a-quark",
    );
    expect(siteLink("architecture/home.md", "architecture.md")).toBe("/docs/architecture/home");
    expect(siteLink("trust.md", "architecture/quark-processes.md")).toBe(
      "/docs/architecture/trust",
    );
    expect(siteLink("../quark-contract.md#sharing-a-quark", "architecture/updates.md")).toBe(
      "/docs/quark-contract#sharing-a-quark",
    );
  });

  it("render every doc the site lists, and no other", () => {
    expect(repoPage("architecture/a-new-page.md")).toBe("architecture/a-new-page");
    expect(repoPage("architecture/API.md")).toBe("architecture/API");
    expect(repoPage("architecture/.hidden.md")).toBeUndefined();
    expect(repoPage("decisions.md")).toBe("decisions");
    expect(repoPage("notes/specs/a.md")).toBeUndefined();
    expect(repoPage("architecture/deeper/page.md")).toBeUndefined();
  });

  it("read a path written with Windows' separators", () => {
    const tree = root(
      paragraph({ type: "link", url: "../quark-contract.md", children: [text("contract")] }),
    );
    repoLinks()(tree, { path: "C:\\repo\\docs\\architecture\\home.md" });
    expect(tree.children?.[0]?.children?.[0]?.url).toBe("/docs/quark-contract");
  });

  it("leave addresses, places and site paths as they are", () => {
    for (const url of ["https://example.com", "#here", "/docs/use/quarks"])
      expect(siteLink(url, "architecture.md")).toBe(url);
  });

  it("link into the public repository for existing files and folders, keeping anchors", () => {
    const tree = root(
      paragraph({ type: "link", url: "../src/sdk/fonts.ts#L10", children: [text("fonts")] }),
    );
    repoLinks()(tree, { path: "/repo/docs/architecture.md" });
    expect(tree.children?.[0]?.children?.[0]?.url).toBe(
      "https://github.com/MatterManipulation/matter/blob/main/src/sdk/fonts.ts#L10",
    );
    expect(siteLink("building-quarks.md", "quark-contract.md")).toBe(
      "https://github.com/MatterManipulation/matter/blob/main/docs/building-quarks.md",
    );
    expect(siteLink("../templates/", "architecture.md")).toBe(
      "https://github.com/MatterManipulation/matter/tree/main/templates",
    );
  });

  it("lose the link but keep the words when the target does not exist or leaves the repository", () => {
    const tree = root(
      paragraph({
        type: "link",
        url: "../notes/specs/effect-and-t3.md",
        children: [text("removed spec")],
      }),
    );
    repoLinks()(tree, { path: "/repo/docs/architecture/processes.md" });
    expect(tree.children?.[0]?.children).toEqual([text("removed spec")]);
    expect(siteLink("notes/specs/effect-sdk.md", "architecture.md")).toBeUndefined();
    expect(siteLink("architecture/does-not-exist.md", "architecture.md")).toBeUndefined();
    expect(siteLink("../../outside.md", "architecture.md")).toBeUndefined();
  });

  it("rewrite repository doc Markdown exports the same way as HTML, leaving code and images untouched", () => {
    const input = [
      "Read [Building quarks](../building-quarks.md) and [the contract](../quark-contract.md#the-package).",
      "Removed: [Effect spec](../notes/specs/effect-and-t3.md) and [missing](does-not-exist.md).",
      "Keep `[code](../building-quarks.md)` and ![pic](diagram.png).",
      "```md",
      "[in fence](../building-quarks.md)",
      "```",
    ].join("\n");
    expect(rewriteRepoLinks(input, "architecture/processes.md")).toBe(
      [
        "Read [Building quarks](https://github.com/MatterManipulation/matter/blob/main/docs/building-quarks.md) and [the contract](/docs/quark-contract#the-package).",
        "Removed: Effect spec and missing.",
        "Keep `[code](../building-quarks.md)` and ![pic](diagram.png).",
        "```md",
        "[in fence](../building-quarks.md)",
        "```",
      ].join("\n"),
    );
  });

  it("refuse a relative link in the site's own pages", () => {
    const tree = root(paragraph({ type: "link", url: "install", children: [text("Install")] }));
    expect(() =>
      repoLinks()(tree, { path: "/repo/site/src/content/docs/start/welcome.md" }),
    ).toThrow();
  });
});

describe("the docs' Markdown", () => {
  it("turns code by system into one set of tabs, the first chosen", () => {
    const tree = root(
      code("system=macos", "a"),
      code("system=linux", "b"),
      paragraph(text("after")),
    );
    docsMarkdown()(tree);
    const [tabs, after] = tree.children ?? [];
    expect(tabs?.data?.hProperties?.className).toEqual(["system-tabs"]);
    const inputs = tabs?.children?.filter((child) => child.data?.hName === "input");
    expect(
      inputs?.map((input) => [input.data?.hProperties?.value, input.data?.hProperties?.checked]),
    ).toEqual([
      ["macos", true],
      ["linux", false],
    ]);
    expect(after?.type).toBe("paragraph");
  });

  it("keeps a Mermaid diagram's source as text for the browser to draw over", () => {
    const tree = root({ type: "code", lang: "mermaid", value: 'flowchart TB\n  a["A <b>"] --> b' });
    docsMarkdown()(tree);
    const [figure] = tree.children ?? [];
    expect(figure?.type).toBe("html");
    expect(figure?.value).toContain("data-diagram");
    expect(figure?.value).toContain('a["A &lt;b&gt;"] --&gt; b');
  });

  it("refuses a system it doesn't know, and the same system twice in a row", () => {
    expect(() => docsMarkdown()(root(code("system=beos", "a")))).toThrow();
    expect(() =>
      docsMarkdown()(root(code("system=linux", "a"), code("system=linux", "b"))),
    ).toThrow();
  });

  it("makes GitHub's note syntax a callout with its title", () => {
    const tree = root({
      type: "blockquote",
      children: [paragraph(text("[!WARNING]\nIt deletes."))],
    });
    docsMarkdown()(tree);
    const [note] = tree.children ?? [];
    expect(note?.data?.hProperties).toEqual({ className: ["callout"], dataKind: "warning" });
    expect(note?.children?.[0]?.data?.hProperties).toEqual({ className: ["callout-title"] });
    expect(note?.children?.[1]?.children?.[0]?.value).toBe("It deletes.");
  });

  it.each(["quark-anatomy", "first-open", "task-wait", "agents-connect"])(
    "draws %s with its accessible description and no visible caption",
    (name) => {
      const alt = `A quark's "parts" & <places>`;
      const tree = root(paragraph({ type: "image", url: `figure:${name}`, alt }));
      docsMarkdown()(tree);
      expect(tree.children?.[0]?.type).toBe("html");
      const document = new DOMParser().parseFromString(
        tree.children?.[0]?.value ?? "",
        "text/html",
      );
      expect(document.querySelector('figure[role="img"]')?.getAttribute("aria-label")).toBe(alt);
      expect(document.querySelector("figcaption")).toBeNull();
      expect(() =>
        docsMarkdown()(root(paragraph({ type: "image", url: "figure:quark-anatomy", alt: "" }))),
      ).toThrow();
      expect(() =>
        docsMarkdown()(root(paragraph({ type: "image", url: "figure:nothing", alt: "x" }))),
      ).toThrow();
    },
  );
});

describe("the docs' figure shapes", () => {
  it("draws a flow's boxes in order, an arrow between each pair, its word on it", () => {
    const drawn = flow([{ title: "A" }, "asks", { title: "B <b>", matter: true }, { title: "C" }]);
    expect(drawn.match(/fig-node"|fig-node /g)).toHaveLength(3);
    expect(drawn.match(/fig-via/g)).toHaveLength(2);
    expect(drawn).toContain('<div class="fig-via">asks</div>');
    expect(drawn).toContain("B &lt;b&gt;");
    expect(drawn.indexOf("fig-node-matter")).toBeGreaterThan(drawn.indexOf("asks"));
  });

  it("refuses a flow that starts or ends with an arrow", () => {
    expect(() => flow(["asks", { title: "A" }])).toThrow();
    expect(() => flow([{ title: "A" }, "asks"])).toThrow();
  });

  it("refuses one name for two figures, across files and against the hand-drawn ones", () => {
    expect(joined([{ a: "1" }, { b: "2" }])).toEqual({ a: "1", b: "2" });
    expect(() => joined([{ a: "1" }, { a: "2" }])).toThrow();
    expect(() => joined([{ a: "1" }], ["a"])).toThrow();
  });

  it("draws a path's steps in order", () => {
    const drawn = steps([
      { who: "You", what: "ask" },
      { who: "Matter", what: "checks", matter: true },
    ]);
    expect(drawn.indexOf("You")).toBeLessThan(drawn.indexOf("Matter"));
    expect(drawn.match(/fig-step-matter/g)).toHaveLength(1);
  });
});

describe("redrawing the docs' diagrams", () => {
  it("draws once more after the run in flight, however often it was asked, and tells that run", async () => {
    const runs: { stale: () => boolean; end: () => void }[] = [];
    const ask = latestOnly((stale) => new Promise<void>((end) => void runs.push({ stale, end })));
    ask();
    ask();
    ask();
    expect(runs).toHaveLength(1);
    expect(runs[0]?.stale()).toBe(true);
    runs[0]?.end();
    await Promise.resolve();
    await Promise.resolve();
    expect(runs).toHaveLength(2);
    expect(runs[1]?.stale()).toBe(false);
    runs[1]?.end();
    await Promise.resolve();
    await Promise.resolve();
    expect(runs).toHaveLength(2);
  });
});

describe("the page for using Matter on another device", () => {
  const page = readFileSync("site/src/content/docs/use/devices.md", "utf8");
  const listed = NAV.flatMap(({ pages }) => pages.filter((entry) => typeof entry === "string"));

  it("is listed where using Matter is explained", () => {
    expect(NAV.find(({ title }) => title === "Use Matter")?.pages).toContain("use/devices");
    expect(page).toMatch(/^---\ntitle: Use Matter on another device\n/u);
  });

  it("draws the figure it asks for and links only to pages the site has", () => {
    for (const [, figure] of page.matchAll(/\(figure:([a-z-]+)\)/gu))
      expect(FIGURES).toHaveProperty(figure ?? "");
    for (const [, path] of page.matchAll(/\]\(\/docs\/([^)#]+)/gu)) expect(listed).toContain(path);
  });
});

/** Every fenced code block in a Markdown page, in order, with common list-item
 * indentation removed. */
function fencedBlocks(markdownPath: string): string[] {
  const source = readFileSync(markdownPath, "utf8");
  const blocks: string[] = [];
  for (const match of source.matchAll(/(^|\n)( *)```[^\n]*\n([\s\S]*?)\n\2```/gu)) {
    const indent = match[2] ?? "";
    const body = match[3] ?? "";
    blocks.push(
      indent
        ? body
            .split("\n")
            .map((line) => (line.startsWith(indent) ? line.slice(indent.length) : line))
            .join("\n")
        : body,
    );
  }
  return blocks;
}

/** Whether `snippet` appears verbatim in `filePath` as a contiguous line range,
 * allowing a single uniform leading indentation in the source file. */
function isVerbatimIn(filePath: string, snippet: string): boolean {
  const sourceLines = readFileSync(filePath, "utf8").replace(/\n$/u, "").split("\n");
  const snippetLines = snippet.split("\n");
  for (let start = 0; start <= sourceLines.length - snippetLines.length; start += 1) {
    const firstSource = sourceLines[start] ?? "";
    const firstSnippet = snippetLines[0] ?? "";
    if (!firstSource.endsWith(firstSnippet)) continue;
    const prefix = firstSource.slice(0, firstSource.length - firstSnippet.length);
    if (!/^ *$/u.test(prefix)) continue;
    let matches = true;
    for (let offset = 1; offset < snippetLines.length; offset += 1) {
      const sourceLine = sourceLines[start + offset] ?? "";
      const snippetLine = snippetLines[offset] ?? "";
      const expected = snippetLine.length === 0 ? "" : `${prefix}${snippetLine}`;
      if (sourceLine !== expected) {
        matches = false;
        break;
      }
    }
    if (matches) return true;
  }
  return false;
}

describe("code blocks in the Make quarks docs stay true to templates/", () => {
  const checked: readonly [string, number, string][] = [
    ["site/src/content/docs/make/anatomy.md", 0, "templates/quark/quark.json"],
    ["site/src/content/docs/make/backend.md", 0, "templates/quark/src/service.ts"],
    ["site/src/content/docs/make/backend.md", 1, "templates/quark/src/service.ts"],
    ["site/src/content/docs/make/backend.md", 2, "templates/examples/watch/src/index.ts"],
    ["site/src/content/docs/make/backend.md", 3, "templates/examples/tools/ui/views.ts"],
    ["site/src/content/docs/make/ui.md", 0, "templates/examples/views/ui/views.ts"],
    ["site/src/content/docs/make/ui.md", 1, "templates/examples/views/ui/index.tsx"],
    ["site/src/content/docs/make/ui.md", 2, "templates/examples/views/ui/styles.css"],
    ["site/src/content/docs/make/ui.md", 3, "templates/examples/settings/src/service.ts"],
    ["site/src/content/docs/make/ui.md", 4, "templates/examples/shortcuts/src/service.ts"],
    ["site/src/content/docs/make/testing.md", 0, "templates/quark/test/starter.test.ts"],
    ["site/src/content/docs/make/permissions.md", 0, "templates/examples/tools/quark.json"],
    ["site/src/content/docs/make/permissions.md", 1, "templates/examples/tools/src/service.ts"],
    ["site/src/content/docs/make/permissions.md", 2, "templates/examples/tools/src/service.ts"],
    ["site/src/content/docs/make/permissions.md", 3, "templates/examples/tools/src/index.ts"],
    ["site/src/content/docs/make/permissions.md", 4, "templates/examples/tools/test/tools.test.ts"],
    ["site/src/content/docs/make/data.md", 0, "templates/quark/src/index.ts"],
    ["site/src/content/docs/make/data.md", 1, "templates/quark/src/index.ts"],
    ["site/src/content/docs/make/data.md", 2, "templates/examples/stored/src/index.ts"],
    ["site/src/content/docs/make/data.md", 3, "templates/examples/settings/quark.json"],
    ["site/src/content/docs/make/skills.md", 0, "templates/examples/gluons/skills/notes/SKILL.md"],
    [
      "site/src/content/docs/make/other-quarks.md",
      0,
      "templates/examples/provider/public/counter.ts",
    ],
    ["site/src/content/docs/make/other-quarks.md", 1, "templates/examples/consumer/src/index.ts"],
    ["site/src/content/docs/make/other-quarks.md", 2, "templates/examples/gluons/ui/views.ts"],
    ["site/src/content/docs/make/other-quarks.md", 3, "templates/examples/gluons/src/index.ts"],
    [
      "site/src/content/docs/make/themes-backgrounds.md",
      0,
      "templates/examples/theme/themes/dusk/colors.toml",
    ],
    ["site/src/content/docs/make/themes-backgrounds.md", 1, "quarks/appearance/quark.json"],
    ["site/src/content/docs/make/themes-backgrounds.md", 2, "quarks/appearance/ui/index.tsx"],
  ];

  it.each(checked)("%s block %i matches %s verbatim", (docPath, index, sourcePath) => {
    const blocks = fencedBlocks(docPath);
    const block = blocks[index];
    expect(block, `missing block ${index} in ${docPath}`).toBeDefined();
    expect(isVerbatimIn(sourcePath, block ?? "")).toBe(true);
  });

  it("lists every Matter tool on connect/what-agents-get", () => {
    const page = readFileSync("site/src/content/docs/connect/what-agents-get.md", "utf8");
    for (const tool of MATTER_TOOL_NAMES) {
      expect(page, `missing ${tool} on connect/what-agents-get.md`).toContain(`\`${tool}\``);
    }
  });
});
