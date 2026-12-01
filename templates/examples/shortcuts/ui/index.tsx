import { defineUi, useCall, useCommand, useLive } from "@matter/sdk/window";
import { Button, ProblemNotice } from "@matter/ui";
import { useRef } from "react";
import { Counter, commands } from "../src/service.js";
import { views } from "./views.js";

function View() {
  const button = useRef<HTMLButtonElement>(null);
  const value = useLive(Counter.value);
  const adding = useCall(Counter.increment);
  useCommand(commands.focus, () => button.current?.focus());
  return (
    <>
      <output>{value}</output>
      <Button ref={button} busy={adding.busy} onClick={() => adding.run()}>
        Add one
      </Button>
      <ProblemNotice problem={adding.problem} />
    </>
  );
}
export default defineUi({ views, components: { main: View } });
