import { useAtomValue } from "@effect/atom-react/Hooks";
import { useConversationHost } from "../src/renderer/conversation-host.tsx";
import { connectionsAtom, deviceAtom } from "../src/renderer/shell/registry.tsx";
import type { DesktopBridge } from "../src/sdk/desktop.ts";

/** The conversation host of the page's own computer, as Matter's page makes
 * it, under a `ShellAtoms` whose bridge is that computer's. */
export function useOwnHost({ allowed }: { bridge: DesktopBridge; allowed: boolean }) {
  const here = useAtomValue(connectionsAtom).here;
  const device = useAtomValue(deviceAtom);
  if (!here || !device) throw new Error("useOwnHost draws under ShellAtoms");
  return useConversationHost({ device, connection: here, here: true, allowed });
}
