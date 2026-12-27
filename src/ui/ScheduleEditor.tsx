import { type FormEvent, useId, useState } from "react";
import { type ClockStyle, clockField, clockOf } from "../sdk/clock.ts";
import type { ConversationAddress } from "../sdk/conversations.ts";
import type { Problem } from "../sdk/errors.ts";
import {
  clockParts,
  dayName,
  type ScheduleDraft,
  type ScheduleRepeat,
  type ScheduleView,
  WEEKDAYS,
  type Weekday,
} from "../sdk/schedules.ts";
import { useScheduleChanges } from "./conversation/schedules.ts";
import { ModalBackdrop, ModalPanel } from "./Modal.tsx";
import {
  Button,
  FieldRow,
  ProblemNotice,
  Segmented,
  Switch,
  TextAreaField,
  TextField,
} from "./primitives.tsx";

/** What the editor opens on: a schedule to change, or a new one on a
 * conversation, as exactly as the opener named it, so an agent made again
 * meanwhile under its key never gets it. `sendsTo` names that conversation
 * where the opener isn't it, as Settings for Matter's. */
export type ScheduleEditing =
  | { schedule: ScheduleView }
  | { conversation: ConversationAddress; sendsTo?: string };

/** The week as the editor lays it out, from Monday. */
const WEEK: readonly Weekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const KINDS = [
  { value: "days", label: "At a time" },
  { value: "once", label: "Once" },
  { value: "hours", label: "Every interval" },
] as const;

/** What the editor holds: the message, and every kind of run, so switching
 * between them loses none. */
interface Form {
  text: string;
  kind: ScheduleRepeat["kind"];
  /** A one-off's day, "YYYY-MM-DD", as a date field gives it. */
  date: string;
  days: readonly Weekday[];
  /** "HH:MM", or "" while what the person typed doesn't read as a time. */
  time: string;
  every: string;
  on: boolean;
}
const pad = (value: number) => String(value).padStart(2, "0");
/** Today on the computer's clock, as a date field gives it. */
function today(): string {
  const now = new Date();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
const NEW: Form = {
  text: "",
  kind: "days",
  date: "",
  days: WEEKDAYS,
  time: "09:00",
  every: "3",
  on: true,
};

function formOf(editing: ScheduleEditing): Form {
  const base = { ...NEW, date: today() };
  if (!("schedule" in editing)) return base;
  const { schedule } = editing;
  const { repeat } = schedule;
  const kept = { ...base, text: schedule.text, on: schedule.on };
  switch (repeat.kind) {
    case "once":
      // A one-off that went is set again by saving it for another time.
      return {
        ...kept,
        kind: "once",
        date: repeat.at.slice(0, 10),
        time: repeat.at.slice(11),
        on: schedule.on || schedule.last?.outcome === "sent",
      };
    case "days":
      return {
        ...kept,
        kind: "days",
        days: repeat.days,
        time: `${pad(repeat.hour)}:${pad(repeat.minute)}`,
      };
    case "hours":
      return { ...kept, kind: "hours", every: String(repeat.every) };
    case "minutes":
    case "reset":
      // A check's agent changes it, and Continue at reset's isn't edited: no row offers it.
      return kept;
  }
}

/** The schedule the form says, or nothing while it says none. */
function draftOf(form: Form): ScheduleDraft | undefined {
  if (!form.text.trim()) return undefined;
  const { text, on } = form;
  if (form.kind === "once") {
    const at = `${form.date}T${form.time}`;
    return clockParts(at) ? { text, repeat: { kind: "once", at }, on } : undefined;
  }
  if (form.kind === "hours") {
    const every = Number(form.every);
    return Number.isInteger(every) && every >= 1 && every <= 168
      ? { text, repeat: { kind: "hours", every }, on }
      : undefined;
  }
  const time = /^(\d{2}):(\d{2})$/.exec(form.time);
  if (!time || form.days.length === 0) return undefined;
  const days = WEEKDAYS.filter((day) => form.days.includes(day));
  return {
    text,
    repeat: { kind: "days", days, hour: Number(time[1]), minute: Number(time[2]) },
    on,
  };
}

/** A time of day the person types, shown in the time format they chose
 * (Settings → General), which a native time field can't follow. What they
 * type in either format counts; until it reads as a time, the form holds
 * none, so it can't be saved, and the field says so. */
function TimeOfDay({
  id,
  value,
  clock,
  onChange,
}: {
  id?: string;
  value: string;
  clock: ClockStyle;
  onChange(time: string): void;
}) {
  const [typed, setTyped] = useState<string>();
  const shown = typed ?? clockField(value, clock);
  const read = clockOf(shown);
  return (
    <TextField
      id={id}
      required
      inputMode="text"
      autoComplete="off"
      value={shown}
      invalid={read === undefined}
      aria-invalid={read === undefined || undefined}
      className="schedule-editor-time"
      onChange={(event) => {
        const text = event.currentTarget.value;
        setTyped(text);
        onChange(clockOf(text) ?? "");
      }}
      // Read, it shows as the format writes it.
      onBlur={() => {
        if (read !== undefined) setTyped(undefined);
      }}
    />
  );
}

/** A schedule's one editor, a dialog: its message, how it repeats, and
 * whether it is on. Saving waits for Matter's answer, and a refusal stays
 * in it; Cancel, Escape or a press outside leave it unsaved. */
export function ScheduleEditor({
  editing,
  clock,
  onClose,
}: {
  editing: ScheduleEditing;
  clock: ClockStyle;
  /** It closed, `saved` or not. */
  onClose(saved: boolean): void;
}) {
  const scheduleChanges = useScheduleChanges();
  const [form, setForm] = useState(() => formOf(editing));
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<Problem>();
  const title = "schedule" in editing ? "Edit schedule" : "New schedule";
  const heading = useId();
  const days = useId();
  const draft = draftOf(form);
  const set = (change: Partial<Form>) => setForm((now) => ({ ...now, ...change }));
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft || saving) return;
    setSaving(true);
    setProblem(undefined);
    const result =
      "schedule" in editing
        ? await scheduleChanges.update(editing.schedule.id, draft)
        : await scheduleChanges.add(editing.conversation, draft);
    setSaving(false);
    if (result.ok) onClose(true);
    else setProblem(result.problem);
  };
  const cancel = () => {
    if (!saving) onClose(false);
  };
  return (
    <ModalBackdrop onClose={cancel} dismissible={!saving} label={`Close ${title}`}>
      <ModalPanel
        as="form"
        width="medium"
        className="schedule-editor"
        aria-labelledby={heading}
        onSubmit={save}
      >
        <h2 id={heading} className="schedule-editor-title">
          {title}
        </h2>
        <fieldset className="schedule-editor-fields" disabled={saving}>
          <FieldRow label="Message">
            <TextAreaField
              data-modal-initial-focus=""
              placeholder="What should the agent do each time?"
              rows={3}
              value={form.text}
              onChange={(event) => set({ text: event.currentTarget.value })}
            />
          </FieldRow>
          <div className="matter-field-row">
            <span className="matter-field-label">Schedule</span>
            <Segmented
              label="Schedule"
              value={form.kind}
              options={KINDS}
              onChange={(kind) => set({ kind })}
            />
          </div>
          {form.kind === "once" ? (
            <div className="schedule-editor-pair">
              <FieldRow label="Date">
                <TextField
                  type="date"
                  required
                  value={form.date}
                  onChange={(event) => set({ date: event.currentTarget.value })}
                />
              </FieldRow>
              <FieldRow label="Time">
                <TimeOfDay value={form.time} clock={clock} onChange={(time) => set({ time })} />
              </FieldRow>
            </div>
          ) : form.kind === "hours" ? (
            <label className="schedule-editor-every">
              Run every
              <TextField
                aria-label="Hours between runs"
                type="number"
                min={1}
                max={168}
                step={1}
                value={form.every}
                onChange={(event) => set({ every: event.currentTarget.value })}
              />
              hours
            </label>
          ) : (
            <>
              <FieldRow label="Time">
                <TimeOfDay value={form.time} clock={clock} onChange={(time) => set({ time })} />
              </FieldRow>
              <div className="matter-field-row">
                <span className="matter-field-label" id={days}>
                  Days
                </span>
                {/* biome-ignore lint/a11y/useSemanticElements: toggles in a row; a fieldset's legend would sit apart from them. */}
                <div className="schedule-editor-days" role="group" aria-labelledby={days}>
                  {WEEK.map((day) => (
                    <button
                      key={day}
                      type="button"
                      aria-label={dayName(day, "long")}
                      aria-pressed={form.days.includes(day)}
                      onClick={() =>
                        set({
                          days: form.days.includes(day)
                            ? form.days.filter((each) => each !== day)
                            : [...form.days, day],
                        })
                      }
                    >
                      {dayName(day)}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}
          <div className="schedule-editor-enabled">
            <span className="matter-field-label">Enabled</span>
            <Switch label="Enabled" checked={form.on} onChange={(on) => set({ on })} />
          </div>
        </fieldset>
        {"sendsTo" in editing && editing.sendsTo && (
          <p className="schedule-editor-to">Sends to {editing.sendsTo}</p>
        )}
        {problem && <ProblemNotice problem={problem} />}
        <div className="schedule-editor-actions">
          <Button variant="ghost" disabled={saving} onClick={cancel}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={!draft || saving}>
            {saving ? "Saving…" : "Save"}
          </Button>
        </div>
      </ModalPanel>
    </ModalBackdrop>
  );
}
