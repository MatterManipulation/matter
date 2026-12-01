import { toast } from "sonner";
import type { AgentBridge } from "../agent/bridge.ts";
import { ON_THE_COMPUTER } from "../contract/on-the-computer.ts";
import { webUrl } from "../contract/web-url.ts";
import { attachmentPath } from "../sdk/attachments.ts";
import type { DesktopBridge } from "../sdk/desktop.ts";
import { IPC_FAILURE, type IpcFailure } from "../sdk/ipc-failure.ts";
import { downloadPage, MATTER_SITE } from "../updates/site.ts";

/** What only the computer's window does (a save chooser, opening a file
 * with the computer's apps) gets in a page on another device: done on the
 * computer, in the door's words. */
const DONE_ON_THE_COMPUTER: IpcFailure = {
  [IPC_FAILURE]: true,
  code: "ON_THE_COMPUTER",
  message: ON_THE_COMPUTER,
};

/** Opens `url` in a tab of this browser, under the press that asked; once no
 * press is live any more, as a browser then blocks a tab, a toast naming
 * `name` holds the link for the person to open. */
function openHere(url: string, name: string): void {
  const open = () => {
    window.open(url, "_blank", "noopener,noreferrer");
  };
  if (navigator.userActivation?.isActive) open();
  else toast(name, { action: { label: "Open", onClick: open } });
}

/** Not offered in a page on another device: nothing there calls it. */
const notOffered = (what: string) => () =>
  Promise.reject(new Error(`${what} isn't offered in a page on another device`));

/**
 * Matter's bridges as a page on another device has them (`inApp` false).
 * What acts on the device that asked acts in this browser and never reaches
 * the server: a link or the download page opens in a tab here, and drafts
 * need no keeping, as a browser keeps its own storage; dictation, which the
 * page doesn't offer here, isn't called. What only the computer's desktop
 * does rejects in the door's words, without asking it: a chooser, which
 * quarks show, and opening or showing a file, which Matter's page does in
 * its own sheet and chooser instead (`openPath` and `showInFolder` of a
 * quark's client, `showOn`).
 */
export function onThisDevice(
  matter: DesktopBridge,
  agent: AgentBridge,
): { matter: DesktopBridge; agent: AgentBridge } {
  const refused = () => Promise.reject(DONE_ON_THE_COMPUTER);
  return {
    matter: {
      ...matter,
      openExternal: async (url) => {
        const web = webUrl(url);
        if (!web) throw new Error("Only web URLs can be opened");
        openHere(web, web);
      },
      openPath: refused,
      showInFolder: refused,
      pickDirectory: refused,
      pickFile: refused,
      pickSaveFile: refused,
      updates: {
        ...matter.updates,
        download: async () => openHere(downloadPage(MATTER_SITE), "Matter's download page"),
      },
      dictation: {
        ...matter.dictation,
        toggle: notOffered("Dictation"),
        openMicrophoneSettings: notOffered("Dictation"),
      },
    },
    agent: {
      ...agent,
      keepDrafts: async () => {},
      openAttachment: async (attachment) => {
        openHere(attachmentPath(attachment), attachment.name);
        return { ok: true };
      },
    },
  };
}
