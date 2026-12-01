import type { Computer } from "../contract/computers.ts";
import { doorClient } from "../contract/door-client.ts";
import { type HeldSocket, type Start, WINDOW_REQUEST } from "../contract/start.ts";
import type { DesktopBridge } from "../sdk/desktop.ts";
import { IPC_FAILURE, UNEXPECTED_MESSAGE } from "../sdk/ipc-failure.ts";
import type { ShellRequest } from "../sdk/windows.ts";
import { bridgesOver, overSocket } from "./bridges.ts";
import { onThisDevice } from "./device-acts.ts";
import { failedThere } from "./failed-there.ts";

/**
 * Connects Matter's page to its own computer's door over `opened`: once the
 * server's snapshot arrives, `window.matter` and `window.matterAgent`, this
 * app's own, are built from it, each read its value as of the snapshot, with what only the device
 * gives (`start`); nothing reads them before. In a page on another device,
 * what acts on a device acts in it (`onThisDevice`). The server asks the
 * page only an agent's window request, which its answerer answers
 * (`answerWindows`). Rejects with the connection's end if it closes first.
 */
export async function connect(opened: HeldSocket, start: Start): Promise<void> {
  let answerer: Parameters<DesktopBridge["answerWindows"]>[0] | undefined;
  const client = doorClient(opened, async (path, args) => {
    if (path !== WINDOW_REQUEST) throw { [IPC_FAILURE]: true, message: UNEXPECTED_MESSAGE };
    // Before the page answers, nothing does, and the server's wait for a
    // window that didn't answer in time ends it.
    return answerer ? answerer(args[0] as ShellRequest) : new Promise(() => {});
  });
  const { shape, reads } = await client.snapshot;
  // A browser on another device isn't at the computer: what fails there
  // without a code names it (`failedThere`).
  const transport =
    start.kind === "app"
      ? overSocket(client, reads)
      : overSocket(
          client,
          reads,
          failedThere(() => (reads["matter.computer"] as Computer).name),
        );
  const { matter, agent } = bridgesOver(shape, transport, {
    windowState: start.windowState,
    platform: start.platform,
    pathOf: start.pathOf,
    served: start.served,
    inApp: start.kind === "app",
    answerWindows: (answer) => {
      answerer = answer;
      return () => {
        if (answerer === answer) answerer = undefined;
      };
    },
  });
  const here = start.kind === "app" ? { matter, agent } : onThisDevice(matter, agent);
  window.matter = here.matter;
  window.matterAgent = here.agent;
}
