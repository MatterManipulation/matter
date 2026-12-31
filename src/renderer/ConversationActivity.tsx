// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/sidebar/SidebarThreadRow.tsx

import { AgentIcon, ComputerMark } from "@matter/ui";
import { useState, useSyncExternalStore } from "react";
import { AGENT_STANDING_WORDS, AGENT_STANDS_ON_PERSON } from "../sdk/agent-state.ts";
import type { ComputerIcon } from "../sdk/computer-icons.ts";
import type { HelperConversation } from "../sdk/conversations.ts";
import { Icon } from "../ui/icons.tsx";
import { onTick } from "./clock.ts";
import {
  ACTIVITY_GROUPS,
  type ActiveConversation,
  groupOf,
  type OpensConversation,
} from "./conversation-activity.ts";
import type { On } from "./shell/notices.ts";

const VISIBLE = 6;
const subscribe = (changed: () => void) => onTick(changed);
const second = () => Math.floor(Date.now() / 1000);

/** Only this label follows Matter's clock, shared by every row and stopped
 * while the page is hidden. Closing the menu removes its listeners. */
export function Elapsed({ since }: { since: number }) {
  const now = useSyncExternalStore(subscribe, second);
  const seconds = Math.max(0, Math.floor((now * 1000 - since) / 1000));
  const text =
    seconds < 60
      ? `${seconds}s`
      : seconds < 3600
        ? `${Math.floor(seconds / 60)}m`
        : `${Math.floor(seconds / 3600)}h`;
  return <span>{text}</span>;
}

/** A computer as a row of home's names it: its icon alone, named, or its name
 * where it has said none. */
export interface RowsComputer {
  readonly name: string;
  readonly icon?: ComputerIcon;
}
export function RowComputer({ of }: { of: RowsComputer | undefined }) {
  if (!of) return null;
  return of.icon ? (
    <ComputerMark computer={{ name: of.name, icon: of.icon }} />
  ) : (
    <span className="nucleus-row-computer">{of.name}</span>
  );
}

/** Something waiting for the person's answer that no conversation's row stands
 * for, such as a quark's own request: who asks, what, and where it is answered. */
export interface WaitingAsk {
  readonly id: string;
  readonly who: string;
  readonly title: string;
  show(): void;
}

/** One line per conversation: a quiet engine mark, whose it is and where,
 * the place cut at its end where the row is short, and its state and time
 * at the right. On home (`computerOf`) it is its name alone, its computer and
 * its time, with its state where the group's heading doesn't say it, under the
 * name where it needs the person. Settled conversations go. */
export function ConversationActivity({
  conversations,
  asks = [],
  computerOf,
  onOpen,
  onFarAsk,
}: {
  conversations: readonly On<ActiveConversation>[];
  /** What waits for the person that no conversation below stands for. */
  asks?: readonly WaitingAsk[];
  /** Home's: a row's computer, while there are several. */
  computerOf?: ((computer: string) => RowsComputer | undefined) | undefined;
  onOpen(owner: OpensConversation, computer: string): void;
  /** A helper another computer started here, waiting on the person: its card. */
  onFarAsk(helper: HelperConversation, computer: string): void;
}) {
  const [expanded, setExpanded] = useState(false);
  if (!conversations.length && !asks.length) return null;
  const shown = expanded ? conversations : conversations.slice(0, VISIBLE);
  return (
    <fieldset className="nucleus-conversations" aria-label="Conversations">
      {ACTIVITY_GROUPS.map((heading, index) => {
        const group = shown.filter((each) => groupOf(each.state) === index);
        const alone = index === 0 ? asks : [];
        if (!group.length && !alone.length) return null;
        return (
          <fieldset key={heading} className="nucleus-conversations-group" aria-label={heading}>
            <legend className="nucleus-conversations-heading">{heading}</legend>
            {alone.map(({ id, who, title, show }) => (
              <button
                key={id}
                type="button"
                role="menuitem"
                className="nucleus-conversation"
                data-state="waiting"
                data-group="person"
                data-menu-row=""
                aria-label={`${who}, ${title}`}
                title={title}
                onClick={show}
              >
                <span className="nucleus-conversation-icon" aria-hidden="true">
                  <Icon name="question" />
                </span>
                <span className="nucleus-conversation-name" aria-hidden="true">
                  {!computerOf && <span className="nucleus-conversation-quark">{who}</span>}
                  <span className="nucleus-conversation-place">
                    {computerOf ? title : `· ${title}`}
                  </span>
                  {computerOf && <span className="nucleus-conversation-says">{who}</span>}
                </span>
              </button>
            ))}
            {group.map((conversation) => {
              const { owner, name, title, state, engine, since, computer } = conversation;
              const at = computerOf?.(computer);
              const words = AGENT_STANDING_WORDS[state];
              // On home one that isn't at work says it under its name.
              const shownWords = computerOf && words === heading ? undefined : words;
              const under = computerOf && groupOf(state) < 2 ? shownWords : undefined;
              const row = (
                <>
                  <span className="nucleus-conversation-icon" aria-hidden="true">
                    <AgentIcon engine={engine} />
                    {state === "failed" ? <Icon name="close" label="Failed" /> : <i />}
                  </span>
                  <span className="nucleus-conversation-name" aria-hidden="true">
                    {computerOf ? (
                      <>
                        <span className="nucleus-conversation-place">
                          {title.place ?? title.quark}
                        </span>
                        {under && <span className="nucleus-conversation-says">{under}</span>}
                      </>
                    ) : (
                      <>
                        <span className="nucleus-conversation-quark">{title.quark}</span>
                        {title.place && (
                          <span className="nucleus-conversation-place">· {title.place}</span>
                        )}
                      </>
                    )}
                  </span>
                  <span className="nucleus-conversation-state">
                    <RowComputer of={at} />
                    {shownWords && !under ? `${shownWords} ` : null}
                    <Elapsed since={since} />
                  </span>
                </>
              );
              const key = JSON.stringify([computer, owner]);
              const said = {
                role: "menuitem",
                className: "nucleus-conversation",
                "data-state": state,
                "data-group": groupOf(state) === 0 ? "person" : undefined,
                "data-menu-row": "",
                "aria-label": [name, at?.name, words].filter(Boolean).join(", "),
                title: name,
              } as const;
              // A helper another computer started here has no conversation
              // here: waiting, its press brings up its card; else it only says.
              if (owner.kind === "helper")
                return AGENT_STANDS_ON_PERSON.has(state) ? (
                  <button
                    key={key}
                    {...said}
                    type="button"
                    onClick={() => onFarAsk(owner, computer)}
                  >
                    {row}
                  </button>
                ) : (
                  <div key={key} {...said} aria-disabled="true">
                    {row}
                  </div>
                );
              return (
                <button key={key} {...said} type="button" onClick={() => onOpen(owner, computer)}>
                  {row}
                </button>
              );
            })}
          </fieldset>
        );
      })}
      {conversations.length > VISIBLE && (
        <button
          type="button"
          role="menuitem"
          className="nucleus-item nucleus-conversations-more"
          data-menu-row=""
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? "Show less" : `Show ${conversations.length - VISIBLE} more`}
        </button>
      )}
    </fieldset>
  );
}
