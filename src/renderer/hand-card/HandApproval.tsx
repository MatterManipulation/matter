import {
  allowLabel,
  asksTo,
  Circle,
  Diff,
  HandCardRow,
  HandCardThing,
  keyed,
  noEnter,
  optionRoles,
  useApprovalAnswer,
  useApprovalFacts,
} from "@matter/ui/host";
import type { ReactNode } from "react";
import type { ApprovalView } from "../../agent/view.ts";
import type { ConversationAddress } from "../../sdk/conversations.ts";

/**
 * What an agent asks to do, on the phone's card: the exact thing, and Decline
 * and Allow in the foot. The engine's other answers are in the conversation,
 * one press away; only with none to open are they rows here.
 */
export function HandApproval({
  approval,
  conversation,
  armed,
  hasConversation,
  on,
  answer,
  foot,
}: {
  approval: ApprovalView;
  conversation: ConversationAddress;
  armed: boolean;
  hasConversation: boolean;
  /** Which computer asks, said over the rest while there are several. */
  on: ReactNode;
  answer(option: string): Promise<boolean>;
  /** The card's foot, under what this asks, holding these circles. */
  foot(says: string, circles: ReactNode): ReactNode;
}) {
  const facts = useApprovalFacts({ approval, step: undefined, folder: undefined, alone: true });
  const { what, edit, exact, full, diffs, patches, input } = facts;
  const { pick, sending, trouble, capture } = useApprovalAnswer({
    approval,
    conversation,
    answer,
    armed,
  });
  const { allow, decline, more } = optionRoles(approval.options);
  const careful = approval.toolKind === "delete" || approval.defaultToNo === true;
  const changes = diffs.length > 0 || patches.length > 0;
  // How far allowing goes, where it is more than this once.
  const allows = allow && allowLabel(allow);
  return (
    <div className="matter-conversation hand-card-ask" {...capture}>
      <HandCardThing>
        {on}
        {what.outside && <p className="hand-card-quiet">Outside {what.outside.path}</p>}
        {what.aside && <p className="hand-card-quiet">{what.aside}</p>}
        {what.named && <p className="hand-card-quiet">{what.named}</p>}
        {keyed(diffs, (diff) => diff.path).map(({ key, item }) => (
          <Diff key={key} diff={item} />
        ))}
        {keyed(patches, (patch) => patch.path).map(({ key, item }) => (
          <Diff key={key} patch={item} />
        ))}
        {exact && !changes && <pre className="hand-card-exact">{edit ? full : exact}</pre>}
        {/* An edit reads best as its diff; its raw input says the same again. */}
        {input !== undefined && !changes && <pre className="hand-card-exact">{input}</pre>}
        {allows && allows !== "Allow" && <p className="hand-card-quiet">{allows}</p>}
        {trouble && (
          <p className="hand-card-trouble" role={trouble.role}>
            {trouble.said}
          </p>
        )}
      </HandCardThing>
      {!hasConversation &&
        more.map((option) => (
          <HandCardRow
            key={option.id}
            held={!armed || sending}
            onKeyDown={noEnter(careful && option.kind.startsWith("allow"))}
            onPress={() => void pick(option.id)}
          >
            {option.name}
          </HandCardRow>
        ))}
      {foot(
        asksTo(approval, what),
        <>
          {decline && (
            <Circle
              icon="close"
              label={decline.name}
              dim={sending}
              held={!armed}
              onPress={() => void pick(decline.id)}
            />
          )}
          {allow && (
            <Circle
              icon="check"
              tone="yes"
              label={allowLabel(allow)}
              dim={sending}
              held={!armed}
              onKeyDown={noEnter(careful)}
              onPress={() => void pick(allow.id)}
            />
          )}
        </>,
      )}
    </div>
  );
}
