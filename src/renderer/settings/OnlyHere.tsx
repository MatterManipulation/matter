import { ConfirmModal, Switch } from "@matter/ui";
import { useState } from "react";
import type { SkillsBridge, SkillsSyncView, YourSkill } from "../../contract/skills.ts";
import { skillTitle } from "../../sdk/skill-file.ts";
import { toastError } from "../QuarkPage.tsx";
import { useConnection, useOnTheComputer } from "../shell/connection.tsx";
import { sharingNote } from "./SkillSharing.tsx";
import { personalSkill } from "./skill-parts.tsx";

/** The computer these skills are on, as its own window or another says it. */
function usePlace() {
  const here = useOnTheComputer();
  const connection = useConnection();
  return here || !connection ? "this computer" : connection.computer.name;
}

export const useOnlyHereLabel = () => `Only on ${usePlace()}`;

/** The switch that keeps one of the person's skills on its computer. Each way
 * asks first: on takes it from the other computers, off sends it to them.
 * None where the skill can't be shared anyway, which its note says. */
export function OnlyHere({
  skills,
  sharing,
  skill: { name, onlyHere, linked },
  onChanged,
}: {
  skills: SkillsBridge;
  sharing: SkillsSyncView | undefined;
  skill: YourSkill;
  onChanged(): void;
}) {
  const place = usePlace();
  const label = useOnlyHereLabel();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!sharing?.ok || linked || sharingNote(sharing, name)) return null;
  const turn = () => {
    setAsking(false);
    setBusy(true);
    skills
      .change(personalSkill({ name }), { kind: "onlyHere", on: !onlyHere })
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
          onChange={() => setAsking(true)}
        />
      </label>
      {asking && (
        <ConfirmModal
          title={onlyHere ? `Share ${title}?` : `Keep ${title} only on ${place}?`}
          body={
            onlyHere
              ? "Your other computers get it while sharing is on."
              : `If your other computers have it, Matter removes it there. The copy on ${place} stays.`
          }
          confirmLabel={onlyHere ? "Share" : "Keep"}
          onCancel={() => setAsking(false)}
          onConfirm={turn}
        />
      )}
    </>
  );
}
