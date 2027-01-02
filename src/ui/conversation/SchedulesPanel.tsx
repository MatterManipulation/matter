import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { ConversationAddress } from "../../sdk/conversations.ts";
import { Icon } from "../icons.tsx";
import { usePopover } from "../popover.ts";
import { Button, ProblemNotice } from "../primitives.tsx";
import { useClockStyle } from "../relative-time.ts";
import { type ScheduleEditing, ScheduleEditor } from "../ScheduleEditor.tsx";
import { ScheduleRow } from "../ScheduleRow.tsx";
import { Risen } from "../sheet.tsx";
import { Tooltip } from "../Tooltip.tsx";
import { useSchedules } from "./schedules.ts";

/** The conversation's schedules: a clock in the box's row while it has any,
 * and the list it opens, each schedule a row as Settings → Schedules shows
 * it. New schedule, a row's Edit, and each count of `start` (the + menu's
 * Schedule…) open the one editor on this conversation. */
export function SchedulesButton({
  owner,
  start = 0,
  onGone,
}: {
  owner: ConversationAddress;
  start?: number;
  /** Takes the keyboard where the list closes with no clock to go back to. */
  onGone?(): void;
}) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<ScheduleEditing>();
  const wrap = useRef<HTMLSpanElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const clock = useClockStyle();
  const shown = useSchedules(owner);
  const schedules = shown.status === "ready" ? shown.schedules : [];
  /** Set as the list or the editor closes: the keyboard goes back to the
   * clock, or, with none left, where `onGone` takes it. */
  const [refocus, setRefocus] = useState(false);
  const gone = useEffectEvent(() => onGone?.());
  useEffect(() => {
    if (!refocus) return;
    setRefocus(false);
    // A press elsewhere that closed the list keeps the focus it gave.
    const held = document.activeElement;
    if (held && held !== document.body && !wrap.current?.contains(held)) return;
    if (toggle.current) toggle.current.focus();
    else gone();
  }, [refocus]);
  const close = () => {
    setOpen(false);
    setRefocus(true);
  };
  const edit = (next: ScheduleEditing) => {
    setOpen(false);
    setEditing(next);
  };
  const startNew = useEffectEvent(() => edit({ conversation: owner }));
  useEffect(() => {
    if (start > 0) startNew();
  }, [start]);
  usePopover([wrap], open, () => setOpen(false), close);
  return (
    <span ref={wrap} className="conversation-schedules">
      {/* Without a schedule there is nothing for it to say: the + menu starts one. */}
      {(open || schedules.length > 0) && (
        <Tooltip label="Schedules">
          <button
            ref={toggle}
            type="button"
            className="conversation-switch conversation-schedules-toggle"
            aria-expanded={open}
            data-on={schedules.some((schedule) => schedule.on) ? "" : undefined}
            onClick={() => (open ? close() : setOpen(true))}
          >
            <Icon name="clock" />
          </button>
        </Tooltip>
      )}
      {open && (
        <Risen className="matter-conversation" opener={wrap} name="Schedules" onClose={close}>
          <div className="conversation-schedules-panel" role="dialog" aria-label="Schedules">
            {shown.status === "loading" && <p className="schedule-list-note">Loading…</p>}
            {shown.status === "failed" && <ProblemNotice problem={shown.problem} />}
            {shown.status === "ready" && shown.unsaved && (
              <ProblemNotice problem={{ message: "Matter couldn't save its schedules." }} />
            )}
            {schedules.length > 0 && (
              <ul className="schedule-list">
                {schedules.map((schedule) => (
                  <ScheduleRow
                    key={schedule.id}
                    schedule={schedule}
                    clock={clock}
                    onEdit={(each) => edit({ schedule: each })}
                  />
                ))}
              </ul>
            )}
            <div className="schedule-list-actions">
              <Button size="sm" onClick={() => edit({ conversation: owner })}>
                New schedule
              </Button>
            </div>
          </div>
        </Risen>
      )}
      {editing && (
        <ScheduleEditor
          editing={editing}
          clock={clock}
          onClose={() => {
            setEditing(undefined);
            setRefocus(true);
          }}
        />
      )}
    </span>
  );
}
