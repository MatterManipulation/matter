import { useAtomValue } from "@effect/atom-react/Hooks";
import { ProblemNotice, SettingsCard, Switch, TextField } from "@matter/ui";
import { useState } from "react";
import type { Problem } from "../sdk/errors.ts";
import { PERSON_LIMITS, type Person } from "../sdk/person.ts";
import { Setting } from "./settings/Setting.tsx";
import { useComputerId } from "./shell/connection.tsx";
import { keepPersonAtom, personAtom } from "./shell/person.ts";
import { useRequest } from "./shell/use-request.ts";

/** `person` with `key` said as `value`: empty text is nothing said. */
function saying(person: Person, key: "name" | "work", value: string): Person {
  const { [key]: _old, ...rest } = person;
  return value.trim() ? { ...rest, [key]: value } : rest;
}

/** The same personal answers agents read, saved on leaving a field or changing the switch. */
export function YouSettings() {
  const computer = useComputerId();
  const person = useAtomValue(personAtom(computer));
  const keep = useRequest(keepPersonAtom(computer));
  const [draft, setDraft] = useState<Person>();
  const said = draft ?? person;
  const [failure, setFailure] = useState<Problem | null>(null);
  const commit = (next: Person) => {
    void keep(next).then((failed) => {
      setFailure(failed ?? null);
      if (!failed) setDraft((current) => (current === next ? undefined : current));
    });
  };
  const field = (key: "name" | "work", label: string) => (
    <TextField
      aria-label={label}
      value={said[key] ?? ""}
      maxLength={PERSON_LIMITS[key]}
      autoComplete={key === "name" ? "given-name" : "off"}
      onChange={(event) => setDraft(saying(said, key, event.target.value))}
      onBlur={() => commit(said)}
    />
  );
  return (
    <section className="you-page" aria-label="About you">
      <p className="you-read">Your agents read this to know who they work for.</p>
      <SettingsCard>
        <Setting id="personName">{(name) => field("name", name)}</Setting>
        <Setting id="personWork">{(name) => field("work", name)}</Setting>
        <Setting id="personCodes">
          {(name) => (
            <Switch
              label={name}
              checked={said.codes === true}
              onChange={(codes) => {
                const next = { ...said, codes };
                setDraft(next);
                commit(next);
              }}
            />
          )}
        </Setting>
      </SettingsCard>
      {failure && <ProblemNotice className="settings-notice" problem={failure} />}
    </section>
  );
}
