import { defineUi, useCall, useLive } from "@matter/sdk/window";
import { Button, ListState, ProblemNotice, TextField } from "@matter/ui";
import { useState } from "react";
import { Greeter } from "../src/service.js";
import "./styles.css";
import { views } from "./views.js";

function View() {
  const greeted = useLive(Greeter.state, (state) => state.greeted);
  const greet = useCall(Greeter.greet);
  const [name, setName] = useState("");
  return (
    <div className="greeter">
      <form
        className="greeter-ask"
        onSubmit={(event) => {
          event.preventDefault();
          void greet.run({ name: name.trim() }).then((done) => done.ok && setName(""));
        }}
      >
        <TextField
          aria-label="Name"
          placeholder="Name"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <Button size="sm" type="submit" busy={greet.busy} disabled={!name.trim()}>
          Greet
        </Button>
      </form>
      <ProblemNotice problem={greet.problem} />
      {greeted.length ? (
        <ul className="greeter-greeted" aria-label="Greeted">
          {greeted.map((each) => (
            <li key={each}>{each}</li>
          ))}
        </ul>
      ) : (
        <ListState>Nobody greeted yet.</ListState>
      )}
    </div>
  );
}

export default defineUi({ views, components: { main: View } });
