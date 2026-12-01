import { Button, ListState, ProblemNotice, SettingsCard } from "@matter/ui";
import {
  type ScheduleEditing,
  ScheduleEditor,
  ScheduleRow,
  useScheduleBook,
} from "@matter/ui/host";
import { type ReactNode, useState } from "react";
import type { ClockStyle } from "../../sdk/clock.ts";
import type { QuarkDescriptor } from "../../sdk/contracts.ts";
import type { ConversationAddress } from "../../sdk/conversations.ts";
import type { ShownConversation } from "../../sdk/desktop.ts";
import { MatterSign } from "../../ui/conversation/marks.tsx";
import { QuarkIcon } from "../../ui/QuarkIcon.tsx";
import { NavIcon } from "../nav-icon.tsx";
import { PageActions } from "./Setting.tsx";

/** The conversation a schedule writes to, as its row names it, and where a
 * press takes the person: Matter's, a quark's agent, by its quark, or a
 * subagent in one of those, whose row opens there. */
function conversationOf(
  conversation: ConversationAddress,
  quarks: readonly QuarkDescriptor[],
): { name: string; icon?: ReactNode; shown: ShownConversation } | undefined {
  if (conversation.kind === "matter")
    return { name: "Matter", icon: <MatterSign />, shown: { kind: "matter" } };
  if (conversation.kind === "helper") {
    if (conversation.parent.kind === "computer") return undefined;
    const tree = conversationOf(conversation.parent, quarks);
    return tree && { ...tree, name: `A subagent in ${tree.name}` };
  }
  if (conversation.kind !== "quark") return undefined;
  const quark = quarks.find((each) => each.installation === conversation.installation);
  if (!quark) return undefined;
  return {
    name: quark.manifest.title,
    ...(quark.iconUrl ? { icon: <QuarkIcon url={quark.iconUrl} /> } : {}),
    shown: { kind: "quark", installation: conversation.installation, key: conversation.key },
  };
}

/** Settings → Schedules: every conversation's schedules, each a row naming
 * the conversation it writes to, and New schedule, which writes to Matter's
 * own: a quark's agent gets one from its own message box. */
export function SchedulesSettings({
  quarks,
  clock,
  onOpen,
}: {
  quarks: readonly QuarkDescriptor[];
  clock: ClockStyle;
  /** Opens a schedule's conversation. */
  onOpen(conversation: ShownConversation): void;
}) {
  const shown = useScheduleBook();
  const [editing, setEditing] = useState<ScheduleEditing>();
  const schedules = shown.status === "ready" ? shown.schedules : [];
  const add = (
    <Button
      size="sm"
      variant="ghost"
      icon={<NavIcon name="add" />}
      onClick={() => setEditing({ conversation: { kind: "matter" }, sendsTo: "Matter" })}
    >
      New schedule
    </Button>
  );
  return (
    <>
      <PageActions>{add}</PageActions>
      {shown.status === "loading" && <ListState tone="loading">Loading schedules…</ListState>}
      {shown.status === "failed" && <ProblemNotice problem={shown.problem} />}
      {shown.status === "ready" && shown.unsaved && (
        <ProblemNotice problem={{ message: "Matter couldn't save its schedules." }} />
      )}
      {shown.status === "ready" &&
        (schedules.length === 0 ? (
          <div className="settings-empty">
            <p>No schedules</p>
            <p className="settings-empty-line">
              A schedule sends a message to an agent at the times you choose.
            </p>
          </div>
        ) : (
          <SettingsCard>
            <ul className="schedule-list">
              {schedules.map((schedule) => {
                const where = conversationOf(schedule.conversation, quarks);
                return (
                  <ScheduleRow
                    key={schedule.id}
                    schedule={schedule}
                    clock={clock}
                    conversation={
                      where && {
                        name: where.name,
                        icon: where.icon,
                        onOpen: () => onOpen(where.shown),
                      }
                    }
                    onEdit={(each) => setEditing({ schedule: each })}
                  />
                );
              })}
            </ul>
          </SettingsCard>
        ))}
      {editing && (
        <ScheduleEditor editing={editing} clock={clock} onClose={() => setEditing(undefined)} />
      )}
    </>
  );
}
