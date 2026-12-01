import type { WebPagesHost } from "@matter/ui/host";
import { useConnection, useOnTheComputer } from "./shell/connection.tsx";

/** What a page on another device shows in place of a web surface or an
 * agent's page, which only Matter's window draws. */
export const WEB_PAGES_ON_THE_COMPUTER = "Web pages show in Matter on the computer.";

/** The computer a part is drawn for, as the page names it: "this computer"
 * in Matter's window on it, else by its name ("On mac"), and "the computer"
 * where the page knows none. */
export function useComputer(): string {
  const onIt = useOnTheComputer();
  const name = useConnection()?.computer.name;
  return onIt ? "this computer" : (name ?? "the computer");
}

/** The computer a part is drawn for, by its name, as a page names where
 * only that computer's own window acts: "the computer" outside any. */
export const useComputerName = (): string => useConnection()?.computer.name ?? "the computer";

/** What a page shows where a control would be that only Matter's own window
 * on the computer it is drawn for acts on: the act, as a sentence, and where
 * it is done ("Update from Matter on studio."). */
export function OnTheComputer({ act }: { act: string }) {
  const name = useComputerName();
  return <span className="matter-on-the-computer">{`${act} from Matter on ${name}.`}</span>;
}

/** Where a quark's web surface asks for its page where none shows one:
 * the place says so, in `says`. */
export const webPagesNowhere = (says: string): WebPagesHost => ({
  ask: (_handle, _slot, _options, told) => {
    told({ kind: "nowhere", says });
    return { set: () => {}, show: () => {}, focus: () => {}, release: () => {} };
  },
  focused: () => undefined,
});

/** In a page on another device: only Matter's window on the computer shows one. */
export const WEB_PAGES_NOWHERE = webPagesNowhere(WEB_PAGES_ON_THE_COMPUTER);
