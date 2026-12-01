// The figures of the docs' connect pages, by the name a page asks for them
// with: `![what it shows](figure:<name>)`.
import { steps } from "../figure-shapes.ts";

export const FIGURES: Record<string, string> = {
  // what-agents-get: a call that waits for the person, as a task.
  "task-wait": steps([
    { who: "The agent", what: "calls a tool that needs your yes" },
    { who: "Matter", what: "checks its allowed action, then answers with a task", matter: true },
    { who: "You", what: "answer the card in Matter" },
    { who: "Matter's agents", what: "hear the result without asking" },
    { who: "An outside agent", what: "reads it with matter_task" },
  ]),
};
