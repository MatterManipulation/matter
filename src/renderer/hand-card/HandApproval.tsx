import {
  allowLabel,
  asksTo,
  Circle,
  Diff,
  fitsFoot,
  further,
  HandCardMeans,
  HandCardNote,
  HandCardRow,
  HandCardThing,
  keyed,
  noEnter,
  optionRoles,
  useApprovalAnswer,
  useApprovalFacts,
  useComputerAway,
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
  opens,
  on,
  answer,
  foot,
}: {
  approval: ApprovalView;
  conversation: ConversationAddress;
  armed: boolean;
  /** Whether its name opens the conversation, where every other answer is. */
  opens: boolean;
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
  // Its computer away nothing goes, and the circles say so.
  const away = useComputerAway();
  const says = asksTo(approval, what);
  const careful = approval.toolKind === "delete" || approval.defaultToNo === true;
  const changes = diffs.length > 0 || patches.length > 0;
  // How far allowing goes, as the engine names it, where it is more than this once.
  const allows = allow && allowLabel(allow);
  return (
    <div className="matter-conversation hand-card-ask" {...capture}>
      <HandCardThing>
        {on}
        {!fitsFoot(says) && <p className="hand-card-heading">{says}</p>}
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
      </HandCardThing>
      <HandCardMeans
        yes={allows === "Allow" ? undefined : allows}
        no={decline && further(decline.name)}
      />
      {trouble && <HandCardNote trouble={trouble.role}>{trouble.said}</HandCardNote>}
      {!opens &&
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
        fitsFoot(says) ? says : "Asks for permission",
        <>
          {decline && (
            <Circle
              icon="close"
              label={decline.name}
              dim={sending || away}
              held={!armed}
              onPress={() => void pick(decline.id)}
            />
          )}
          {allow && (
            <Circle
              icon="check"
              tone="yes"
              label={allowLabel(allow)}
              dim={sending || away}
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
