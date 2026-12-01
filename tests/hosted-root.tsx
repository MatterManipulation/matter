import { ConversationHostContext } from "@matter/ui/host";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { conversationHost } from "./bridge-fixture.ts";

/** A root that draws under a conversation host of the test's own computer,
 * as Matter's page does: its agents are what the test set as Matter's
 * (`conversationHost`). A host drawn inside replaces it. */
export function hostedRoot(container: Element | DocumentFragment) {
  const root = createRoot(container);
  const host = conversationHost();
  return {
    render: (node: ReactNode) =>
      root.render(
        <ConversationHostContext.Provider value={host}>{node}</ConversationHostContext.Provider>,
      ),
    unmount: () => root.unmount(),
  };
}
