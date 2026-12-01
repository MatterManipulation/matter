import { defineUi, useCall, useLive } from "@matter/sdk/window";
import { Button, ProblemNotice, StatusDot } from "@matter/ui";
import { Watch } from "../src/service.js";
import "./styles.css";
import { views } from "./views.js";

function View() {
  const state = useLive(Watch.state);
  // Shows that it runs, and why it failed, rather than a button that seems to do nothing.
  const checking = useCall(Watch.checkNow);
  const [latest] = state.checks;
  return (
    <div className="watch">
      <header className="watch-header">
        {latest && <StatusDot tone={latest.ok ? "ok" : "danger"} />}
        <span className="watch-note">{latest?.note ?? "No checks yet"}</span>
        <Button size="sm" busy={checking.busy} onClick={() => void checking.run()}>
          {checking.busy ? "Checking…" : "Check now"}
        </Button>
      </header>
      <ProblemNotice problem={checking.problem} />
      {state.checks.length > 1 && (
        <ol className="watch-checks" aria-label="Earlier checks">
          {state.checks.slice(1).map((entry) => (
            <li key={entry.at} className="watch-check">
              <StatusDot tone={entry.ok ? "ok" : "danger"} title={entry.ok ? "OK" : "Failing"} />
              <time dateTime={entry.at}>{new Date(entry.at).toLocaleString()}</time>
              <span className="watch-note">{entry.note}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

export default defineUi({ views, components: { main: View } });
