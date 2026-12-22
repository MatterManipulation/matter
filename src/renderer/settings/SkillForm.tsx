import {
  Button,
  FieldRow,
  ModalBackdrop,
  ModalPanel,
  ProblemNotice,
  Switch,
  TextAreaField,
  TextField,
} from "@matter/ui";
import { type FormEvent, useId, useState } from "react";
import { type Problem, problemOf } from "../../sdk/errors.ts";

/** A skill's folder name from its name as a person types it, `skillTitle`
 * the other way: "Weekly report" is `weekly-report`. What a folder can't be
 * named is refused where it is made, never changed here. */
const folderNameOf = (title: string) => title.trim().toLowerCase().replace(/\s+/g, "-");

/** The dialog that names a skill, or a file of one: a new one, a skill's with
 * when agents use it, or one the person has. It stays open, with why, while
 * `onSubmit` is refused. */
export function SkillForm({
  title,
  action,
  name = "",
  asksWhen = false,
  ofFile = false,
  onlyHereLabel,
  onSubmit,
  onClose,
}: {
  title: string;
  action: string;
  /** Its name now, as a person reads it. */
  name?: string;
  asksWhen?: boolean;
  /** It names a file, by its path in the skill. */
  ofFile?: boolean;
  /** Offers to keep the skill on its computer, in these words. */
  onlyHereLabel?: string | undefined;
  /** `to` is the name its folder takes, or the file's path as typed. */
  onSubmit(to: string, when: string, onlyHere: boolean): Promise<void>;
  onClose(): void;
}) {
  const heading = useId();
  const [typed, setTyped] = useState(name);
  const [when, setWhen] = useState("");
  const [onlyHere, setOnlyHere] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem>();
  const complete = typed.trim() !== "" && (!asksWhen || when.trim() !== "");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy || !complete) return;
    if (typed.trim() === name) return onClose();
    setBusy(true);
    setProblem(undefined);
    const to = ofFile ? typed.trim() : folderNameOf(typed);
    onSubmit(to, when.trim(), onlyHere).then(onClose, (cause) => {
      setProblem(problemOf(cause));
      setBusy(false);
    });
  };
  return (
    <ModalBackdrop label={`Close ${title}`} onClose={onClose} dismissible={!busy}>
      <ModalPanel
        as="form"
        width="medium"
        className="matter-confirm-modal"
        aria-labelledby={heading}
        onSubmit={submit}
      >
        <h2 id={heading} className="matter-confirm-title">
          {title}
        </h2>
        <div className="matter-confirm-body skill-form">
          <FieldRow
            label="Name"
            hint={ofFile && "To put it in a folder, type the folder first: examples/notes.md"}
          >
            <TextField
              data-modal-initial-focus=""
              value={typed}
              disabled={busy}
              autoComplete="off"
              placeholder={ofFile ? "notes.md" : "Weekly report"}
              onFocus={(event) => event.currentTarget.select()}
              onChange={(event) => setTyped(event.target.value)}
            />
          </FieldRow>
          {asksWhen && (
            <FieldRow label="When to use">
              <TextAreaField
                rows={3}
                noResize
                value={when}
                disabled={busy}
                placeholder="Writing the weekly report for the team"
                onChange={(event) => setWhen(event.target.value)}
              />
            </FieldRow>
          )}
          {onlyHereLabel && (
            <label className="skill-only-here">
              <span>{onlyHereLabel}</span>
              <Switch
                label={onlyHereLabel}
                checked={onlyHere}
                disabled={busy}
                onChange={setOnlyHere}
              />
            </label>
          )}
          <ProblemNotice problem={problem} />
        </div>
        <div className="matter-confirm-actions">
          <Button disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} disabled={!complete}>
            {action}
          </Button>
        </div>
      </ModalPanel>
    </ModalBackdrop>
  );
}
