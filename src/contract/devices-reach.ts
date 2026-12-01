import type { DevicesReach, ReachStep } from "../sdk/devices.ts";

/** Where the person reads it: on the computer Matter runs on, or on a page
 * of a device paired with it. */
export type ReadOn = "computer" | "device";

const computerOf = (on: ReadOn) => (on === "computer" ? "this computer" : "the computer");

/** The one line that says what to do, and where, for a step. */
export const stepLine = (step: ReachStep, on: ReadOn): string => {
  const computer = computerOf(on);
  switch (step) {
    case "install":
      return `Install Tailscale on ${computer} and sign in to it.`;
    case "signIn":
      return `Open Tailscale on ${computer} and sign in.`;
    case "https":
      return "In Tailscale's admin console, under DNS, turn on MagicDNS and HTTPS Certificates.";
    case "restart":
      return `Tailscale on ${computer} didn't answer. Restart it.`;
  }
};

/** Where Tailscale is got, for the person and an agent alike. */
const DOWNLOAD = "https://tailscale.com/download";
/** Where the person turns on HTTPS names for their tailnet. */
const ADMIN_DNS = "https://login.tailscale.com/admin/dns";

/** The page that does a step, where one does: Settings → Connections'
 * link for it, and what an agent tells the person to open. */
export const stepPage = (step: ReachStep): { label: string; url: string } | undefined =>
  step === "install"
    ? { label: "Get Tailscale", url: DOWNLOAD }
    : step === "https"
      ? { label: "Open Tailscale's admin console", url: ADMIN_DNS }
      : undefined;

/** A command that wants the person's password is theirs to run: an agent's
 * shell has nowhere for them to type it. */
const NO_PASSWORD = "Never ask for their password here.";

/** What an agent does about a step on `platform`, and what only the person
 * can. Matter runs none of it. No sign-in link ever reaches the person
 * through the agent: a misled one could hand over another's, and their
 * machine would join the person's network. */
export const stepGuidance = (step: ReachStep, platform: NodeJS.Platform): string => {
  switch (step) {
    case "install":
      return platform === "linux"
        ? `The person runs \`curl -fsSL https://tailscale.com/install.sh | sh\` in a terminal, typing their password there. ${NO_PASSWORD} Then call again.`
        : `The person installs it from ${DOWNLOAD}${platform === "darwin" ? " or the App Store" : ""}. Then call again.`;
    case "signIn":
      return `${
        platform === "linux"
          ? `The person runs \`sudo tailscale up\` in a terminal and opens the sign-in link it prints there; if it says tailscaled isn't running, \`sudo systemctl start tailscaled\` first. ${NO_PASSWORD}`
          : "The person signs in with the Tailscale app on this computer."
      } Never give them a sign-in link, and never run \`tailscale up\` for them. Then call again.`;
    case "https":
      return `Only the person can: at ${ADMIN_DNS}, turn on MagicDNS and HTTPS Certificates. Then call again.`;
    case "restart":
      return "Ask the person to open or restart Tailscale, then call again.";
  }
};

/** Tailscale didn't turn Serve's forward, as Settings → Connections and an
 * agent read it first. */
export const NOT_ALLOWED = "Tailscale didn't allow it.";
/** What Settings → Connections says when Tailscale didn't turn Serve's
 * forward on or off, above the command that does: the refusal's own words.
 * Only the computer's page has the switch. */
export const REFUSED = `${NOT_ALLOWED} Run this in a terminal on this computer:`;

/** What an agent reads when Tailscale didn't turn the forward: `command`
 * does it from a terminal. On Linux, which wants root, the person runs it
 * once with `sudo`, typing their password there. */
export const refusedGuidance = (command: string, platform: NodeJS.Platform): string =>
  platform === "linux"
    ? `Tailscale wants root here: the person runs \`sudo ${command}\` once in a terminal on this computer, typing their password there. ${NO_PASSWORD}`
    : `Run \`${command}\` in a terminal on this computer.`;

/** What Settings → Connections says, as a failure, while Tailscale Funnel
 * puts Matter's address on the internet, above the command that stops it. */
export const FUNNEL_ON = "Matter's address is open to the internet through Tailscale Funnel.";

/** What Settings → Connections says, as a failure, while Serve sends
 * Matter's address to another Matter on this computer, which answered as
 * Matter does. */
export const ADDRESS_TAKEN =
  "Another Matter on this computer is already open to your devices. Turn off Remote access there first.";
/** The same, while another program answers there (or the forward leaves
 * this computer), above the command that frees the address. */
export const PROGRAM_TAKEN =
  "Another program on this computer uses Matter's address on your Tailscale network. To free it, run this in a terminal on this computer:";

/** What Settings → Connections says, as a failure with a way to read again,
 * while what Tailscale Serve does with Matter's address couldn't be read, or
 * is something Matter doesn't read. */
export const SERVE_UNREAD =
  "Matter couldn't tell what Tailscale Serve does with its address on this computer, so it leaves it as it is.";

/** What an agent reads while another program holds Matter's address:
 * `command` frees it, which the person runs, with `sudo` on Linux. */
export const takenGuidance = (command: string, platform: NodeJS.Platform): string =>
  `Ask the person whether what uses that address is something they need; if not, ${
    platform === "linux"
      ? `they run \`sudo ${command}\` once in a terminal on this computer, typing their password there. ${NO_PASSWORD}`
      : `they run \`${command}\` in a terminal on this computer.`
  } Then call again.`;

/** What an agent reads while Funnel is on for Matter's address: `command`
 * turns it off, which the person runs, with `sudo` on Linux. Nothing pairs
 * until it is off. */
export const funnelGuidance = (command: string, platform: NodeJS.Platform): string =>
  `${
    platform === "linux"
      ? `The person runs \`sudo ${command}\` once in a terminal on this computer, typing their password there. ${NO_PASSWORD}`
      : `The person runs \`${command}\` in a terminal on this computer.`
  } Nothing pairs until Funnel is off. Then call again.`;

/** What a terminal says before the address. */
const ADDRESS_LINE = "Your devices open Matter at";

/** The reach as one line of a terminal, on the computer. A step there says
 * first what it is for, and that it takes a new start: the terminal reads
 * Tailscale once, as the server starts. */
export const reachLine = (reach: DevicesReach): string =>
  reach.kind === "step"
    ? `To open Matter from another device: ${stepLine(reach.step, "computer")} Then start Matter again.`
    : reach.kind === "funnel"
      ? `${FUNNEL_ON} Run this to stop it, then start Matter again: ${reach.command}`
      : reach.kind === "unknown"
        ? `${SERVE_UNREAD} Run \`tailscale serve status\` to see it, then start Matter again.`
        : reach.kind === "taken"
          ? reach.command === undefined
            ? `${ADDRESS_TAKEN} Then start Matter again.`
            : `${PROGRAM_TAKEN} ${reach.command} Then start Matter again.`
          : reach.kind === "command"
            ? `Run this so your devices can reach Matter: ${reach.command}`
            : `${ADDRESS_LINE} ${reach.address}`;
