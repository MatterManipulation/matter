import { defineUi, type QuarkViewProps, useRead } from "@matter/sdk/window";
import { AgentConversation, Button, ListState, ProblemNotice } from "@matter/ui";
import { DESK } from "../src/desk.js";
import { Desk } from "../src/service.js";
import "./styles.css";
import { views } from "./views.js";

function View({ client }: QuarkViewProps) {
  // The backend gets the agent before its conversation draws.
  const opened = useRead(Desk.open);
  if (opened.kind === "ready")
    return (
      <div className="desk">
        <AgentConversation
          agent={DESK}
          onOpenLink={(url) => client.openExternal(url)}
          empty={
            <ListState>
              Desk works in a folder of its own. Ask it here, or have another agent hand it a task.
            </ListState>
          }
        />
      </div>
    );
  if (opened.kind === "failed")
    return (
      <div className="desk-problem">
        <ProblemNotice problem={opened.problem} />
        <Button size="sm" onClick={opened.again}>
          Try again
        </Button>
      </div>
    );
  return <ListState tone="loading">Opening Desk…</ListState>;
}

export default defineUi({ views, components: { main: View } });
