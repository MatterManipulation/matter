/** One hardcoded host Matter's own code contacts over the network, paired
 * with the plain sentence that documents it. */
export interface OutboundHost {
  readonly host: string;
  readonly when: "automatic" | "onAction";
  readonly sentence: string;
}

/**
 * Every hardcoded outbound host Matter's own code reaches over the network.
 * Adding a new hardcoded outbound URL in `src/` fails
 * `tests/about-privacy-hosts.test.ts` until it is listed here and documented
 * in `docs/architecture/trust.md` and `site/src/content/docs/use/data.md`.
 */
export const MATTER_OUTBOUND_HOSTS: readonly OutboundHost[] = [
  {
    host: "mattermanipulation.com",
    when: "automatic",
    sentence:
      "Checks for Matter updates about hourly, downloads updates, reads the signed official marketplace list when browsed or when official quarks are installed, and downloads official quark archives.",
  },
  {
    host: "registry.npmjs.org",
    when: "onAction",
    sentence:
      "Downloads what Claude needs to run the first time you use Claude, and installs a quark's packages when its lockfile points to npm.",
  },
  {
    host: "huggingface.co",
    when: "onAction",
    sentence:
      "Downloads the local speech model when you press Download for dictation (following its download redirect to Hugging Face's CDN).",
  },
  {
    host: "claude.ai",
    when: "onAction",
    sentence:
      "Downloads Claude Code's installer when you press Install for Claude; running that installer also fetches from Claude's own download servers.",
  },
  {
    host: "chatgpt.com",
    when: "onAction",
    sentence:
      "Loads app logos in Integrations and downloads Codex’s installer when you press Install. The installer also fetches from OpenAI’s release servers or GitHub.",
  },
  {
    host: "files.openai.com",
    when: "onAction",
    sentence: "Loads logos for Codex apps you see in Integrations.",
  },
  {
    host: "claude.com",
    when: "onAction",
    sentence: "Loads Claude’s public connector directory for Integrations.",
  },
  {
    host: "assets.claude.com",
    when: "onAction",
    sentence: "Loads logos for Claude connectors you see in Integrations.",
  },
  {
    host: "www.gstatic.com",
    when: "onAction",
    sentence: "Loads Google product logos for Antigravity plugins you see in Integrations.",
  },
  {
    host: "opencode.ai",
    when: "onAction",
    sentence:
      "Downloads OpenCode's installer when you press Install for OpenCode; running that installer also fetches from npm.",
  },
  {
    host: "antigravity.google",
    when: "onAction",
    sentence:
      "Loads the public plugin directory and downloads Antigravity’s installer when you choose Install for Antigravity.",
  },
] as const;

/** One plain-English line inside Settings → About's "What connects to where" disclosure. */
export interface PrivacyConnectionItem {
  readonly text: string;
  readonly hosts?: readonly string[];
}

/** Plain-English groups for Settings → About's closed-by-default disclosure,
 * organised by WHEN a connection happens. */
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
        text: "Downloads what Claude needs to run, once, the first time you use Claude.",
        hosts: ["registry.npmjs.org"],
      },
      {
        text: "Downloads the local speech model when you press Download for dictation.",
        hosts: ["huggingface.co"],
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
        text: "In Integrations, the engine you choose may start its servers and contact connected services to check them.",
      },
      {
        text: "Integrations reads public directories from Claude and Google. Your engine checks its own marketplaces and installs or removes plugins you choose.",
        hosts: ["claude.com", "antigravity.google"],
      },
      {
        text: "Matter loads logos for the Codex apps, Claude connectors and Antigravity plugins you see in Integrations.",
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
