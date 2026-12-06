// The figures of the docs' start pages, by the name a page asks for them
// with: `![what it shows](figure:<name>)`.
import { flow, steps } from "../figure-shapes.ts";

export const FIGURES: Record<string, string> = {
  "ask-and-build": flow([
    { title: "You ask", lines: ["in your own words"] },
    { title: "Matter's agent", lines: ["builds a quark"], matter: true },
    { title: "Your quark is ready", lines: ["ask again to change it"] },
  ]),
  "first-open": steps([
    { who: "The intro", what: "Your name, then a few seconds." },
    {
      who: "Choose your agent",
      what: "An engine found on your computer is already selected. Choose when it asks you.",
    },
    { who: "The workspace", what: "Matter's conversation opens.", matter: true },
  ]),
};
