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
        summary:
          "The map: Matter in one picture, a thirty-minute reading path, and every part's page.",
      },
      {
        repo: "quark-contract",
        title: "Quark contract",
        summary:
          "The exact rules a quark is built to: its folder, manifest, interfaces and limits.",
      },
      {
        repo: "decisions",
        title: "Design decisions",
        summary: "The decisions that give Matter its shape, newest first, each with its reason.",
      },
      {
        repo: "not-done",
        title: "What is not done",
        summary: "What Matter decided and doesn't do yet, and what is unverified.",
      },
      {
        repo: "glossary",
        title: "Matter's words",
        summary: "The words Matter's docs and code use in a sense of their own.",
      },
    ],
  },
  {
    title: "Architecture, part by part",
    pages: [
      {
        repo: "architecture/processes",
        title: "What runs where",
        summary: "Matter's processes, what each owns, and what talks to what.",
      },
      {
        repo: "architecture/calls",
        title: "A call's path",
        summary: "How a window's button and an agent's tool call reach a quark's method.",
      },
      {
        repo: "architecture/live-state",
        title: "Live state",
        summary: "How a value in a quark's backend reaches its windows and stays current.",
      },
      {
        repo: "architecture/home",
        title: "The home",
        summary:
          "The files Matter keeps in its home, their formats, and how other formats are refused.",
      },
      {
        repo: "architecture/sdk-and-channel",
        title: "The SDK and the channel",
        summary: "What the SDK exports, and how main and a quark's process talk.",
      },
      {
        repo: "architecture/quark-processes",
        title: "A quark's life",
        summary:
          "A quark's process from start to stop: its phases, commands, supervision and shutdown.",
      },
      {
        repo: "architecture/dependencies-and-gluons",
        title: "Quarks that use each other, and gluons",
        summary:
          "How one quark uses another's interfaces, and how gluons are offered, held and drawn.",
      },
      {
        repo: "architecture/packages",
        title: "What a built quark holds",
        summary: "What a built quark package holds.",
      },
      {
        repo: "architecture/kit",
        title: "How a quark is built and tested",
        summary:
          "The kit quark repositories build and test with, and how Matter builds packages again.",
      },
      {
        repo: "architecture/updates",
        title: "Matter's updates",
        summary:
          "How Matter downloads a newer version of itself, checks it, and falls back when it doesn't start.",
      },
      {
        repo: "architecture/quark-updates",
        title: "Quark updates and marketplaces",
        summary: "How quark updates are checked and reviewed, and how marketplaces are read.",
      },
      {
        repo: "architecture/agent",
        title: "Agents and engines",
        summary: "The process Matter's agent runs in, and main's handle on it.",
      },
      {
        repo: "architecture/agent-engines",
        title: "Engines and drivers",
        summary: "The contract every engine's driver meets, and each driver.",
      },
      {
        repo: "architecture/agent-conversation",
        title: "The conversation and its engine session",
        summary: "A conversation's files, its session on an engine, and its journal.",
      },
      {
        repo: "architecture/agent-turns",
        title: "Turns",
        summary: "A turn's life: how it ends, Send now, forks, plans and usage limits.",
      },
      {
        repo: "architecture/agent-tools",
        title: "An agent's tools, skills, cards and MCP Apps",
        summary: "What an agent's session is given, and what its calls show.",
      },
      {
        repo: "architecture/agent-subagents",
        title: "Subagents",
        summary: "Subagents an agent runs on another engine.",
      },
      {
        repo: "architecture/agent-schedules",
        title: "Schedules",
        summary: "Messages a conversation sends itself at a set time.",
      },
      {
        repo: "architecture/agent-timeline",
        title: "How a conversation is drawn",
        summary: "How the journal becomes the conversation a person reads.",
      },
      {
        repo: "architecture/quark-agents",
        title: "Quarks' agents",
        summary: "Agents a quark runs of its own: their names, engines, identity and schedules.",
      },
      {
        repo: "architecture/web-surfaces",
        title: "Web surfaces",
        summary: "The web pages quarks show, and who is behind a call.",
      },
      {
        repo: "architecture/endpoint",
        title: "The endpoint",
        summary:
          "The one endpoint every agent reaches Matter through, and Matter's own tools on it.",
      },
      {
        repo: "architecture/palette",
        title: "The search box",
        summary: "The palette's index and opening a path from a message.",
      },
      {
        repo: "architecture/shell",
        title: "The page's state",
        summary:
          "How Matter's page holds what main pushes, asks main, saves, and draws only what changed.",
      },
      {
        repo: "architecture/first-open",
        title: "The first open",
        summary:
          "The first open, Matter's preferences, Settings' rows and what the person said about themselves.",
      },
      {
        repo: "architecture/dictation",
        title: "Dictation",
        summary: "Holding a key to write by voice.",
      },
      {
        repo: "architecture/trust",
        title: "What is trusted, and by whom",
        summary:
          "What a quark is trusted with, the window's policy, and what waits for the person.",
      },
      {
        repo: "architecture/lifecycle",
        title: "Resource lifecycle",
        summary: "What owns each long-lived thing in main, and how it ends.",
      },
    ],
  },
];
