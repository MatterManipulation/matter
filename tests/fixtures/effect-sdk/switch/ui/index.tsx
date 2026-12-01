import { defineUi, useCall, useLive } from "@matter/sdk/window";
import { Button, ProblemNotice } from "@matter/ui";
import { Switch } from "../src/service.js";
import { views } from "./views.js";

function View() {
  const { on } = useLive(Switch.state);
  const set = useCall(Switch.set);
  return (
    <>
      <output aria-label="Switch">{on ? "On" : "Off"}</output>
      <Button busy={set.busy} onClick={() => set.run({ on: !on })}>
        {on ? "Turn off" : "Turn on"}
      </Button>
      <ProblemNotice problem={set.problem} />
    </>
  );
}

export default defineUi({ views, components: { main: View } });
