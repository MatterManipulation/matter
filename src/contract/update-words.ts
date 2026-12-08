import type { UpdateStatus } from "../sdk/updates.ts";
import type { PageUpdatesView } from "./channels.ts";

/** Where Matter's own update stands, in the words Settings → About says
 * under Version, which an agent reads too: none for a Matter that takes no
 * updates. A download says it downloads until its version is placed, the
 * check and unpack after its last byte included. */
export function checkWords(status: UpdateStatus): string | undefined {
  switch (status.kind) {
    case "off":
      return undefined;
    case "checking":
      return "Checking for updates…";
    case "upToDate":
      return "Up to date";
    case "downloading":
    case "unpacking":
      return `Downloading Matter ${status.version}…`;
    case "freshDownload":
      return `Matter ${status.version} needs a new download`;
    case "outOfReach":
      return `Matter ${status.version} is out, but this Matter can't update to it by itself`;
    case "noSpace":
      return `There isn't enough disk space for Matter ${status.version}`;
    case "failed":
      return status.message;
  }
}

/** What Settings → About and the mark's menu say once no check has read
 * Matter's update feed and trusted it for a week, beside the download page. */
export const FEED_STALE = "Matter hasn't been able to check for updates for a week";

/** What the person presses to check now, while no version is ready. */
export const CHECK_FOR_UPDATES = "Check for updates";

/** Where this computer's own update stands, as an agent reads it: the
 * version running, a version ready and what the person does to take it,
 * and the row's line, in Settings → About's words. */
export function updateSentences(view: PageUpdatesView): string {
  const { version, status, ready, didntStart, feedStale, testBuilds } = view;
  const said = [`Matter ${version}.`];
  if (testBuilds)
    said.push(
      testBuilds.following
        ? "It follows test builds, which the person leaves from Settings → About."
        : "It runs a test build, which the person leaves from Settings → About.",
    );
  if (didntStart) said.push(`Matter ${didntStart} didn't start, so this is the version before it.`);
  if (feedStale)
    said.push(
      `${FEED_STALE}: the newest Matter is on its download page, for the person to install.`,
    );
  if (ready)
    said.push(
      `Matter ${ready.version} is ready: the person ${ready.how === "restart" ? "restarts into it" : "installs it"} from Settings → About.`,
    );
  if (status.kind === "off") said.push("It takes no updates.");
  // Beside a version ready, a check that found nothing newer says nothing more.
  else if (!(ready && status.kind === "upToDate")) {
    const words = checkWords(status) ?? "";
    said.push(/[.…]$/.test(words) ? words : `${words}.`);
  }
  return said.join(" ");
}
