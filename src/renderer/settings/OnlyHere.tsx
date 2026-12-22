import { ConfirmModal, Switch } from "@matter/ui";
import { useState } from "react";
import type { SkillsBridge, SkillsSyncView } from "../../contract/skills.ts";
import { skillTitle } from "../../sdk/skill-file.ts";
import { toastError } from "../QuarkPage.tsx";
import { useConnection, useOnTheComputer } from "../shell/connection.tsx";
import { personalSkill } from "./skill-parts.tsx";

/** "Only on this computer", or its name where Settings is at another one. */
export function useOnlyHereLabel() {
  const here = useOnTheComputer();
  const connection = useConnection();
  return here || !connection ? "Only on this computer" : `Only on ${connection.computer.name}`;
}

/** The switch that keeps one of the person's skills on its computer while the
 * others are shared: on its card and its page. None where the skill can't be
 * shared anyway, which its note says. */
export function OnlyHere({
  skills,
  sharing,
  name,
}: {
  skills: SkillsBridge;
  sharing: SkillsSyncView | undefined;
  name: string;
}) {
  const label = useOnlyHereLabel();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!sharing?.ok || !sharing.enabled) return null;
  const held = sharing.heldBack.find((skill) => skill.name === name);
  if (held && held.reason !== "onlyHere") return null;
  const keep = (on: boolean) => {
    setAsking(false);
    setBusy(true);
    skills
      .change(personalSkill({ name }), { kind: "onlyHere", on })
      .catch(toastError)
      .finally(() => setBusy(false));
  };
  const title = skillTitle(name);
  return (
    <>
      <label className="skill-only-here">
        <span title={label}>{label}</span>
        <Switch
          label={`${label}: ${title}`}
          checked={held !== undefined}
          busy={busy}
          onChange={(on) => (on ? setAsking(true) : keep(false))}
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
