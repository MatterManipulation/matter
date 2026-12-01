import { defineUi, useCall, useLive } from "@matter/sdk/window";
import { Button, ProblemNotice, StatusDot } from "@matter/ui";
import { type Check, Watch } from "../src/service.js";
import { views } from "./views.js";

function CheckRow({ check }: { check: Check }) {
  return (
    <li>
      <StatusDot tone={check.ok ? "ok" : "danger"} /> {check.note}
    </li>
  );
}

function View() {
  const [latest, ...earlier] = useLive(Watch.state, (state) => state.checks);
  const check = useCall(Watch.checkNow);
  return (
    <>
      <header>
        {latest && <StatusDot tone={latest.ok ? "ok" : "danger"} />}
        <span>{latest?.note ?? "No checks yet"}</span>
        <Button busy={check.busy} onClick={() => check.run()}>
          Check now
        </Button>
      </header>
      <ProblemNotice problem={check.problem} />
      <ol aria-label="Earlier checks">
        {earlier.map((c) => (
          <CheckRow key={c.at} check={c} />
        ))}
      </ol>
    </>
  );
}

export default defineUi({ views, components: { main: View } });
