/** One plain-English line inside Settings → About's "What connects to where" disclosure. */
export interface PrivacyConnectionItem {
  readonly text: string;
  readonly hosts?: readonly string[];
}

/** Plain-English groups for Settings → About's closed-by-default disclosure,
 * organised by WHEN a connection happens, naming every hardcoded host Matter's
 * own code reaches: a new outbound URL in `src/` fails
 * `tests/about-privacy-hosts.test.ts` until its host is here,
 * in `docs/architecture/trust.md` and in `site/src/content/docs/use/data.md`. */
export const PRIVACY_CONNECTIONS: readonly {
  readonly heading: string;
  readonly items: readonly PrivacyConnectionItem[];
}[] = [
  {
    heading: "By itself",
    items: [
      {
        text: "Checks for Matter updates about hourly, and downloads them when ready.",
        hosts: ["mattermanipulation.com"],
      },
      {
        text: "Checks installed agents for updates about once an hour. The check names the agent, and for Antigravity, your operating system and processor type.",
        hosts: [
          "registry.npmjs.org",
          "formulae.brew.sh",
          "antigravity-cli-auto-updater-974169037036.us-central1.run.app",
        ],
      },
      {
        text: "Checks installed quarks that came from a Git address at start and about hourly, using your Git sign-in where needed.",
      },
    ],
  },
  {
    heading: "When you ask",
    items: [
      {
        text: "Downloads and runs an agent's installer, which then downloads the agent from its maker's own servers.",
        hosts: ["claude.ai", "chatgpt.com", "opencode.ai", "antigravity.google"],
      },
      {
        text: "Updates an agent using its own updater, npm or Homebrew, which contact their download servers.",
      },
      {
        text: "Downloads what Claude needs to run, once, the first time you use Claude.",
        hosts: ["registry.npmjs.org"],
      },
      {
        text: "Downloads the local speech model when you press Download for dictation.",
        hosts: ["huggingface.co"],
      },
      {
        text: "Asks for the web pages on the card of a check you start, as often as it says, with no cookies or sign-in. Its agent can also run it at once, between those times.",
      },
      {
        text: "Downloads a quark's packages when you install or build it, from wherever its own files point, and reads a marketplace's list when you add or browse it.",
        hosts: ["mattermanipulation.com"],
      },
    ],
  },
  {
    heading: "What you open",
    items: [
      {
        text: "Web pages in Browser or another quark, apps an agent shows, and web images in answers each contact their own site, as any browser does. Links open in your system's browser.",
      },
    ],
  },
  {
    heading: "Your agents",
    items: [
      {
        text: "In Providers, the engine you choose may start its servers and contact connected services to check them.",
      },
      {
        text: "Providers reads the public connector directory from Claude. Your engine checks its own marketplaces and installs or removes plugins you choose.",
        hosts: ["claude.com"],
      },
      {
        text: "Matter loads logos for the Codex apps, Claude connectors and Antigravity plugins you see in Providers.",
        hosts: ["chatgpt.com", "files.openai.com", "assets.claude.com", "www.gstatic.com"],
      },
      {
        text: "Each agent's own program talks to its maker with your sign-in to sign in, read models and limits, and handle your messages; Matter is not in between and keeps no copy on any server.",
      },
    ],
  },
  {
    heading: "Your own devices",
    items: [
      {
        text: "Connects your computers and phone only over your Tailscale network, with no server of Matter's between. Tailscale sets up the connection and its certificate, which can make the computer's Tailscale name public.",
      },
    ],
  },
] as const;

/** Said once inside the disclosure: what every request to Matter's own site carries. */
export const MATTER_SITE_REQUEST_NOTE =
  "Requests to mattermanipulation.com carry no account, installation ID or cookie. Like any web request they show your internet address; an update check names your operating system and processor type, and a download names the version or quark asked for.";
