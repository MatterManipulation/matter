// A terminal held elsewhere names its computer and says whether the person
// is at it (`useComputer`, `useHere`), with its `on`, tries to go to its quark's place, and
// names its window: what Matter's slot answers it, read across the bundle's
// edge. Its window reads every computer's terminals, marks its own, draws
// each computer's in a block of its own (`OnEach`), in that computer's scope,
// and saves on another computer's run from a part that goes as soon as it
// sent (`useLastingCall`); an `on` it doesn't reach draws Matter's line.
// It says whether its own computer is reached (`useComputer().reached`) and
// which computers at its source aren't (`useUnreached`).
import { defineService } from "@matter/sdk";
import {
  defineUi,
  type LastingCall,
  On,
  OnEach,
  type On as OnKey,
  useComputer,
  useEverywhere,
  useHere,
  useLastingCall,
  useNavigate,
  useUnreached,
  useWindowName,
} from "@matter/sdk/window";
import * as Schema from "effect/Schema";
import { useCallback, useEffect, useState } from "react";
import { views } from "./views.js";

const terminals = defineService("terminals", {
  names: Schema.Array(Schema.String),
  save: { input: { edits: Schema.Finite }, output: Schema.Struct({ saved: Schema.Finite }) },
});

type Sent = ReturnType<LastingCall<{ edits: number }, { saved: number }, never>>;

/** Sends its edits on the run it is drawn for, once, as it mounts. */
function Saver({ onSent }: { onSent: (sent: Sent) => void }) {
  const save = useLastingCall(terminals.save);
  useEffect(() => onSent(save({ edits: 3 })), [save, onSent]);
  return <p className="saver">Saving</p>;
}

function Terminals() {
  const everywhere = useEverywhere(terminals.names);
  const reached = useComputer()?.reached;
  const unreached = useUnreached();
  const [saving, setSaving] = useState<OnKey | null>(null);
  const [saved, setSaved] = useState("");
  const onSent = useCallback((sent: Sent) => {
    // The part that sent goes at once; its save still answers.
    setSaving(null);
    void sent.then((lasted) =>
      setSaved(
        lasted.outcome === "answered" && lasted.ok ? `saved ${lasted.value.saved}` : lasted.outcome,
      ),
    );
  }, []);
  return (
    <>
      <output className="terminals-reached">{String(reached)}</output>
      <output className="terminals-unreached">
        {unreached.map(({ name }) => name).join(", ")}
      </output>
      <output className="terminals-everywhere">
        {everywhere.map(({ name, own }) => `${name}${own ? " (own)" : ""}`).join(", ")}
      </output>
      <OnEach of={everywhere}>
        {({ name, value }) => <TerminalsOf name={name} names={value} />}
      </OnEach>
      {everywhere
        .filter(({ own }) => !own)
        .map(({ on, name }) => (
          <button key={on} type="button" onClick={() => setSaving(on)}>
            Save on {name}
          </button>
        ))}
      {saving && (
        <On on={saving}>
          <Saver onSent={onSent} />
        </On>
      )}
      <output className="terminals-saved">{saved}</output>
      <div className="terminals-gone">
        <On on={"a-computer-gone/terminal" as OnKey}>
          <p>Drawn</p>
        </On>
      </div>
    </>
  );
}

/** One computer's terminals, as `OnEach` gave them, and the computer a hook
 * inside its block answers for: its own scope. */
function TerminalsOf({ name, names }: { name: string; names: readonly string[] }) {
  return (
    <output className="terminals-of">{`${name}: ${names.join()} at ${useComputer()?.name}`}</output>
  );
}

function Terminal({ id }: { id: string }) {
  const here = useHere();
  const computer = useComputer();
  const navigate = useNavigate<typeof views>();
  const [tried, setTried] = useState("");
  useWindowName(`Held ${id}`);
  return (
    <article className="held-terminal">
      <output className="held-here">{here ? "here" : "not here"}</output>
      <output className="held-computer">{computer?.name ?? "nowhere"}</output>
      <output className="held-on">{computer?.on}</output>
      <button
        type="button"
        onClick={() => {
          try {
            navigate("terminals", {});
            setTried("moved");
          } catch {
            setTried("refused");
          }
        }}
      >
        Go to {id}
      </button>
      <span className="held-tried">{tried}</span>
    </article>
  );
}

export default defineUi({
  views,
  components: { terminals: Terminals, shell: () => <p>A shell</p>, terminal: Terminal },
});
