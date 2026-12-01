// The figures of the docs' use pages, by the name a page asks for them
// with: `![what it shows](figure:<name>)`.
import { flow, steps } from "../figure-shapes.ts";

export const FIGURES: Record<string, string> = {
  "agent-turn": steps([
    { who: "You", what: "Send a message." },
    { who: "The agent", what: "Works step by step. The mark turns into a black hole." },
    {
      who: "A step that needs you",
      what: "Waits in the panel over the message box.",
      matter: true,
    },
    { who: "You", what: "Answer the card." },
    { who: "The agent", what: "Goes on, then answers." },
  ]),
  "request-path": flow([
    { title: "An agent or a quark", lines: ["wants to act"] },
    "asks",
    {
      title: "Matter",
      lines: ["shows a card", "in the conversation", "or under the mark"],
      matter: true,
    },
    { title: "You", lines: ["answer it"] },
    "hears",
    { title: "The asker", lines: ["acts, or doesn't"] },
  ]),
  "quark-install": flow([
    { title: "A source", lines: ["a marketplace", "or a Git address"] },
    "fetches",
    {
      title: "Matter's card",
      lines: ["the code, its version", "its allowed actions"],
      matter: true,
    },
    "you say yes",
    { title: "Installed", lines: ["exactly that code"] },
    { title: "Actions off", lines: ["until you allow them"] },
  ]),
  "browser-take-over": flow([
    { title: "An agent works", lines: ["in a tab, its pointer showing"] },
    "you click, or Take over",
    { title: "The agent waits", lines: ["the tab is yours"] },
    "Resume",
    { title: "It goes on" },
  ]),
  "terminal-proposal": flow([
    { title: "An agent", lines: ["proposes a command", "with its reason"] },
    { title: "A card", lines: ["at your prompt"] },
    { title: "You", lines: ["Run, Edit or Deny"] },
    "hears",
    { title: "The agent", lines: ["exit status", "end of the output"] },
  ]),
  "another-device": flow([
    { title: "Your device", lines: ["Matter's app"] },
    "your Tailscale network, HTTPS",
    { title: "Tailscale Serve", lines: ["on the computer"] },
    { title: "Matter", lines: ["on the computer"], matter: true },
  ]),
  "quark-notification": steps([
    { who: "A quark", what: "Has something to tell you." },
    { who: "Matter", what: "The first time, asks you to let it.", matter: true },
    { who: "The mark", what: "While Matter is in front, it drops from it: Open or Dismiss." },
    { who: "Its Overview", what: "In Settings, where missed ones wait." },
  ]),
  "what-leaves": flow([
    { title: "Your computer", lines: ["your messages and files", "what agents read and see"] },
    { title: "The engine", lines: ["Claude, Codex or another"] },
    { title: "Its provider", lines: ["Anthropic, OpenAI…"] },
  ]),
  "quark-fails": flow([
    { title: "A quark fails", lines: ["in its own process:", "the rest run on"] },
    { title: "Matter shows it", lines: ["in the mark", "the menu names it"], matter: true },
    { title: "You choose", lines: ["Start again, or", "Ask Matter to fix it"] },
  ]),
};
