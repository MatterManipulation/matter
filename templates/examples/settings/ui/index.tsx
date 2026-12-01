import { defineUi, useCall, useLive } from "@matter/sdk/window";
import { Button, ListState, ProblemNotice } from "@matter/ui";
import { Keyed } from "../src/service.js";
import { views } from "./views.js";

function View() {
  const { hasKey } = useLive(Keyed.state);
  const calling = useCall(Keyed.request);
  if (!hasKey) return <ListState>Set its key on the Settings tab in Settings.</ListState>;
  return (
    <>
      <Button busy={calling.busy} onClick={() => void calling.run()}>
        Call the service
      </Button>
      <ProblemNotice problem={calling.problem} />
    </>
  );
}

export default defineUi({ views, components: { main: View } });
