import { Button, ProblemNotice, SettingRow, SettingsCard, Switch } from "@matter/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import type { HeldBackReason, SkillsBridge, SkillsSyncView } from "../../contract/skills.ts";
import { problemOf } from "../../sdk/errors.ts";
import { WaitingLine } from "../../ui/waiting.tsx";

const LABEL = "Same on all my computers";

const reasons: Record<HeldBackReason, string> = {
  link: "Contains a link to a file or folder.",
  tooLarge: "Larger than 10 MB.",
  tooManyFiles: "More than 500 files.",
  name: "A name won’t work on every computer.",
  unreadable: "Matter couldn’t read its files.",
};

export function sharingNote(view: SkillsSyncView | undefined, name: string) {
  if (!view?.ok || !view.enabled) return;
  const held = view.heldBack.find((skill) => skill.name === name);
  if (held) return `Not shared. ${reasons[held.reason]}`;
}

/** A push can overtake a read or a switch response, including one from
 * another computer. Only the latest view gets to set the switch. */
export function useSkillSharing(skills: SkillsBridge, shown: boolean, readYours: () => void) {
  const [view, setView] = useState<SkillsSyncView>();
  const [busy, setBusy] = useState(false);
  const revision = useRef(0);
  const request = useCallback(
    async (enabled?: boolean) => {
      const at = ++revision.current;
      try {
        const next = await (enabled === undefined ? skills.sync() : skills.setSync(enabled));
        if (at === revision.current) setView(next);
      } catch (cause) {
        if (at === revision.current) setView({ ok: false, problem: problemOf(cause) });
      }
    },
    [skills],
  );
  useEffect(() => {
    if (!shown) return;
    const stop = skills.onSync((next) => {
      revision.current++;
      setView(next);
      readYours();
    });
    void request();
    return () => {
      revision.current++;
      stop();
    };
  }, [shown, skills, request, readYours]);

  return {
    view,
    busy,
    reload: () => void request(),
    change: (enabled: boolean) => {
      setBusy(true);
      void request(enabled).finally(() => setBusy(false));
    },
  };
}

export function SkillSharing({ view, busy, change, reload }: ReturnType<typeof useSkillSharing>) {
  return (
    <SettingsCard>
      <SettingRow
        name={LABEL}
        description="Share your skills, edits and removals across paired computers. Newer changes replace older ones."
        note={
          view?.ok && view.enabled ? (
            view.unshared.map((computer) => (
              <div key={computer.id}>Update Matter on {computer.name} to share skills.</div>
            ))
          ) : view && !view.ok ? (
            <ProblemNotice problem={view.problem} />
          ) : undefined
        }
      >
        {!view ? (
          <WaitingLine>Checking…</WaitingLine>
        ) : view.ok ? (
          <Switch label={LABEL} checked={view.enabled} busy={busy} onChange={change} />
        ) : (
          <Button size="sm" onClick={reload}>
            Try again
          </Button>
        )}
      </SettingRow>
    </SettingsCard>
  );
}
