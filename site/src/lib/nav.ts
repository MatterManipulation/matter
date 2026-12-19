// The docs' sections and the order of their pages: the one list the navigation,
// previous and next, and llms.txt are read from. A written page is listed by its
// file's path under src/content/docs; the build fails on a page that is listed
// but missing, or written but not listed (see docs-pages.ts).

/** A page Matter's docs/ folder already holds, rendered as it is: `repo` is its
 * path there without `.md`, and its address under /docs. */
interface RepoPage {
  repo: string;
  title: string;
  summary: string;
}
/** A page the site draws from Matter's code (src/pages/docs/reference/). */
interface DrawnPage {
  drawn: string;
  title: string;
  summary: string;
}
export type NavEntry = string | RepoPage | DrawnPage;

export interface NavSection {
  title: string;
  pages: readonly NavEntry[];
}

export const NAV: readonly NavSection[] = [
  { title: "Start", pages: ["start/welcome", "start/install", "start/first-open"] },
  {
    title: "Use Matter",
    pages: [
      "use/desktop",
      "use/agent",
      "use/skills",
      "use/quarks",
      "use/terminal",
      "use/browser",
      "use/marketplaces",
      "use/requests",
      "use/notifications",
      "use/appearance",
      "use/devices",
      "use/data",
      "use/troubleshooting",
    ],
  },
  {
    title: "Make quarks",
    pages: [
      "make/ask-your-agent",
      "make/anatomy",
      "make/first-quark",
      "make/backend",
      "make/ui",
      "make/web",
      "make/skills",
      "make/other-quarks",
      "make/permissions",
      "make/data",
      "make/testing",
      "make/sharing",
      "make/themes-backgrounds",
    ],
  },
  { title: "Connect agents", pages: ["connect/outside-agents", "connect/what-agents-get"] },
  {
    title: "Reference",
    pages: [
      {
        drawn: "reference/matter-tools",
        title: "Matter's tools",
        summary: "Every tool Matter's endpoint serves besides the quarks' own, as agents see it.",
      },
      {
        drawn: "reference/themes",
        title: "Themes",
        summary: "Every theme Matter paints with, and the file that makes one.",
      },
      {
        drawn: "reference/fonts",
        title: "Fonts",
        summary: "Every font Matter ships, each drawn in its own face.",
      },
      {
        drawn: "reference/colour-roles",
        title: "Colour roles",
        summary: "The colours every surface and quark styles with, in the theme you're reading in.",
      },
      {
        drawn: "reference/platforms",
        title: "Platforms",
        summary: "The systems and chips Matter runs on.",
      },
    ],
  },
  {
    title: "Under the hood",
    pages: [
      {
        repo: "architecture",
        title: "How Matter works",
        summary: "Matter in one picture, with contributor architecture maps on GitHub.",
      },
      {
        repo: "quark-contract",
        title: "Quark contract",
        summary:
          "The exact rules a quark is built to: its folder, manifest, interfaces and limits.",
      },
      {
        repo: "glossary",
        title: "Matter's words",
        summary: "The words Matter's docs and code use in a sense of their own.",
      },
    ],
  },
];
