import { type ReactNode, useContext } from "react";
import type { HelperElsewhere } from "../../sdk/agent-entries.ts";
import type { HelperConversation } from "../../sdk/conversations.ts";
import type { ToolPart } from "./flow-types.ts";
import { HelperView } from "./HelperView.tsx";
import { ConversationHostContext } from "./host.ts";

/**
 * A helper started on another computer, opened from its row: its own
 * conversation there, at that computer's address for it (the tree this
 * computer started there, by the ID that computer knows this one by), in the
 * same column a helper here opens in, drawn in that computer's scope through
 * this page's own connection to it (`ConversationHost.onComputer`), with
 * nothing of this computer's conversation inside it (`ComputerBoundary`):
 * the person writes to it, stops it and answers it as there. Ended, it reads
 * from what that computer keeps, with no box: its agent gives it more work.
 * Where it can't open, the column says why in its place.
 */
export function FarHelperView({
  part,
  far,
  starterRole,
  covered,
  onOpenLink,
  onBack,
}: {
  part: ToolPart;
  far: HelperElsewhere;
  starterRole: string;
  covered: boolean;
  onOpenLink(url: string): void | Promise<void>;
  onBack(): void;
}) {
  const host = useContext(ConversationHostContext);
  const { id, name, device } = far.on;
  const address: HelperConversation = {
    kind: "helper",
    parent: { kind: "computer", device, tree: far.helper },
    helper: far.helper,
  };
  // Ended, it rests there: what it said reads from what that computer keeps,
  // and only its agent gives it more work (through this computer's Send).
  const state = part.call.subagent?.state;
  const ended =
    state !== undefined && state !== "running"
      ? {
          line: `Ended. Ask ${starterRole === "Lead" ? "the lead agent" : starterRole} to continue.`,
          gone: `It ended and is no longer kept on ${name}.`,
        }
      : undefined;
  const view = (
    shows: { address: HelperConversation } | { instead: string },
    above?: ReactNode,
  ) => (
    <HelperView
      part={part}
      shows={shows}
      elsewhere
      {...(ended ? { ended } : {})}
      starterRole={starterRole}
      covered={covered}
      onOpenLink={onOpenLink}
      onBack={onBack}
      {...(above === undefined ? {} : { above })}
    />
  );
  // Said in place of its conversation, under the same head and way back.
  const said = (instead: string) => view({ instead });
  if (!host?.onComputer)
    return said(`This page doesn't reach ${name}, so what is there can't open here.`);
  const opened = host.onComputer(id, name, (above) => view({ address }, above));
  return "drawn" in opened ? opened.drawn : said(opened.cannot);
}
