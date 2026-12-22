import { ConfirmModal, Switch } from "@matter/ui";
import { useState } from "react";
import type { SkillsBridge, SkillsSyncView, YourSkill } from "../../contract/skills.ts";
import { skillTitle } from "../../sdk/skill-file.ts";
import { toastError } from "../QuarkPage.tsx";
import { useConnection, useOnTheComputer } from "../shell/connection.tsx";
import { sharingNote } from "./SkillSharing.tsx";
import { personalSkill } from "./skill-parts.tsx";

/** "Only on this computer", or its name where Settings is at another one. */
export function useOnlyHereLabel() {
  const here = useOnTheComputer();
  const connection = useConnection();
  return here || !connection ? "Only on this computer" : `Only on ${connection.computer.name}`;
}

/** Whether a skill can be set to stay on its computer: while sharing is on,
 * and before it is, with another computer to share with, since turning it on
 * there or here copies every other skill at once. */
export const canKeepHere = (sharing: SkillsSyncView | undefined, others: boolean) =>
  sharing?.ok === true && (sharing.enabled || others);

/** The switch that keeps one of the person's skills on its computer: on its
 * card and its page. None where the skill can't be shared anyway, which its
 * note says. */
export function OnlyHere({
  skills,
  sharing,
  skill: { name, onlyHere },
  others,
  onChanged,
}: {
  skills: SkillsBridge;
  sharing: SkillsSyncView | undefined;
  skill: YourSkill;
  /** The person has other computers. */
  others: boolean;
  onChanged(): void;
}) {
  const label = useOnlyHereLabel();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!sharing?.ok || !canKeepHere(sharing, others) || sharingNote(sharing, name)) return null;
  const keep = (on: boolean) => {
    setAsking(false);
    setBusy(true);
    skills
      .change(personalSkill({ name }), { kind: "onlyHere", on })
      .catch(toastError)
      .finally(() => {
        setBusy(false);
        onChanged();
      });
  };
  const title = skillTitle(name);
  return (
    <>
      <label className="skill-only-here">
        <span title={label}>{label}</span>
        <Switch
          label={`${label}: ${title}`}
          checked={onlyHere}
          busy={busy}
          // Not shared yet, it is on no other computer to be removed from.
          onChange={(on) => (on && sharing.enabled ? setAsking(true) : keep(on))}
        />
      </label>
      {asking && (
        <ConfirmModal
          title={`Keep ${title} o${label.slice(1)}?`}
          body="Matter removes it from your other computers when they connect. It stays here as it is."
          confirmLabel="Keep only here"
          onCancel={() => setAsking(false)}
          onConfirm={() => keep(true)}
        />
      )}
    </>
  );
}
