// The figures of the docs' make pages, by the name a page asks for them
// with: `![what it shows](figure:<name>)`.
import { flow, steps } from "../figure-shapes.ts";

export const FIGURES: Record<string, string> = {
  // ask-your-agent: from a request to a running quark, and round again.
  "ask-loop": steps([
    { who: "You ask", what: "in Matter's conversation" },
    { who: "The agent builds", what: "in workshop/<id>" },
    { who: "Matter installs", what: "checks, builds, starts it", matter: true },
    { who: "Its window opens", what: "if it has one" },
    { who: "Ask again", what: "to change it" },
  ]),

  // first-quark: the commands of a quark made by hand, in order.
  "dev-loop": steps([
    { who: "matter-quark new", what: "makes the folder, from the starter or an example" },
    { who: "matter-quark check", what: "type-checks it and reads quark.json as an install would" },
    { who: "matter-quark test", what: "runs its tests" },
    { who: "Install from folder…", what: "Matter builds it and starts it", matter: true },
    { who: "matter-quark dev", what: "installs it again after each save" },
  ]),

  // backend: one call, from a window's button to a handler and back.
  "call-path": flow([
    { title: "A window's button", lines: ["useCall(List.add)"] },
    "run(input)",
    { title: "Matter", lines: ["checks the allowed action"], matter: true },
    { title: "Your handler", lines: ["in the quark's process"] },
    "its answer",
    { title: "The window", lines: ["a value, or a problem"] },
  ]),

  // data: a write in the backend, to every window that reads it.
  "state-path": flow([
    { title: "Your handler", lines: ["list.change(…)"] },
    { title: "The data folder", lines: ["list.json written"] },
    { title: "Matter", lines: ["sends what changed"], matter: true },
    { title: "Every window", lines: ["useLive redraws"] },
  ]),

  // other-quarks: one quark calling another through its contract.
  "contract-call": flow([
    { title: "The consumer", lines: ["uses: [counter.v1]"] },
    "count.read()",
    { title: "Matter", lines: ["routes it to the provider"], matter: true },
    { title: "The provider", lines: ["implements counter.v1"] },
  ]),

  // other-quarks: an item one quark offers, held and drawn in another.
  "gluon-held": flow([
    { title: "The owner", lines: ["offers find and describe"] },
    { title: "The picker", lines: ["the person picks an item"], matter: true },
    { title: "The holder", lines: ["keeps its reference"] },
    { title: "The owner draws it", lines: ["live, wherever it's held"] },
  ]),

  // permissions: an allowed action, from its declaration to the act.
  "permission-life": steps([
    { who: "quark.json", what: "declares the action, such as send" },
    { who: "Matter", what: "starts it off", matter: true },
    {
      who: "The person",
      what: "turns it on in Allowed actions, or on Matter's card at an agent's first call",
    },
    { who: "A call", what: 'reaches a method with permission: "send"' },
    { who: "Matter", what: "refuses it with PERMISSION_OFF while it's off", matter: true },
    { who: "Person.confirm", what: "asks, and Matter checks the action again at the yes" },
    { who: "Your handler", what: "acts on exactly what the confirmation card showed" },
  ]),

  // skills: a skill, from its file to the agent that reads it.
  "skill-reach": flow([
    { title: "SKILL.md", lines: ["skills/<name>/"] },
    { title: "The build", lines: ["checks it, packages it"], matter: true },
    { title: "Discovery", lines: ["native skills or matter_skill"] },
    { title: "When needed", lines: ["they read the body"] },
  ]),

  // sharing: a quark from its folder to someone's Matter, and its updates.
  "sharing-path": steps([
    { who: "Your quark's folder", what: "copied, committed and pushed" },
    { who: "A marketplace", what: "a Git repository" },
    { who: "The person's review", what: "version, source, actions", matter: true },
    { who: "Installed", what: "built from source" },
    { who: "Update", what: "when its folder changes, reviewed again" },
  ]),

  // themes-backgrounds: thirteen colours, and the roles Matter makes of them.
  "theme-roles": flow([
    { title: "colors.toml", lines: ["thirteen colours"] },
    { title: "Matter", lines: ["derives every colour role"], matter: true },
    { title: "Every window", lines: ["surfaces, borders, text"] },
  ]),
};
