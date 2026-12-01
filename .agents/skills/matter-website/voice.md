# The site's voice

Follow `.agents/skills/matter-build/writing.md` first. On this site, AI slop looks like explaining instead of showing, stacking guarantees, chaining clauses, repeating the same rhythm in every block, and vague-grand phrasing ("brings your quarks and your agent together"). Every line must change what the reader does or understands.

## The landing

- Tell a story and show Matter at work (real windows, examples, particles). Never explain mechanisms (allowed actions, how quarks connect, build steps); mechanics belong in the documentation.
- One heading, then at most one plain line. Concrete beats abstract, without forcing an example into a line.
- Cut section intros that restate what follows (such as "Every theme and font Matter ships. Pick one and the page takes it.").

## The documentation

Write like good developer-tool documentation: a person explaining to a colleague.

- **Lead with what the reader does.** Headings name tasks or things ("Install Matter", "Change it", "Write a skill"); number steps when order matters.
- **Second person, present tense, plain verbs:** "Open a quark's page in Settings and choose **Agents**."
- **Explain a concept once**, briefly where first needed, then link to it. Point to `/docs/...` and the quark contract instead of repeating.
- **Show it:** example prompts and code in blocks, tables for shared attributes, varied shapes.
- **Limits in one honest place:** state each limit once where the reader meets it ("Quarks run while Matter is open").
- **Matter's exact UI words in bold:** **Quarks** in **Settings**, **Turn off**.
- **One idea per sentence; common path first.** Split dense commit-style sentences and place rare cases below the main path. A fresh agent reading cold without code catches these well.

## Rejected lines, and why

| Rejected | Why |
| --- | --- |
| "These are in Matter's official marketplace, which Matter's Marketplace window lists too, ready to install. From here, copy one for your agent and paste it into Matter's conversation; either way, Matter shows you what it will install before anything does." | Clause chain, semicolon, reassurance tail; explains the page instead of letting it show. Now: "Copy one for your agent, or install it from Matter's Marketplace window." |
| "Matter brings your quarks and your agent together. A quark's tools that act as you, such as sending or deploying, stay off until you turn them on." | Vague-grand opener, then mechanics on a landing. |
| "What holds them together." | Too short and abstract to say anything. |
| "Quarks can work together, so the hours you log in Studio can show up in your Budget." / "…so the hours one tracks can turn into invoices in another." | Names the example quarks and forces a contrived example. |
| "Installing from a folder on your computer asks nothing of you. Installing someone else's quark from Git always asks first." | Policy stated as a rule, and untrue besides. |
| "The quark keeps its data, its saved passwords and tokens, its switches and its windows' places." | Guarantee list nobody acts on. |
| "An app that starts with an agent, and becomes what you need." | Replaced by the tagline: "Yours to shape". |
| "It stays." / "Everything in its place." / "Yours, in order." / "Organised." (and variants) | Too cheesy. Needs an organising idea in the spirit of "It's there tomorrow" or "Yours to keep"; section cut until a line lands. |
| "Browser's **Sites** page in Settings lists your answers, with **Take back** on each." | Rejected UI wording. Each answer is a menu of **Allowed**, **Blocked** or **Ask again**, and **Ask again** forgets it. Not **Ask each time**, because autonomous agents never ask. |
| "**Bring back** puts its answer into your next message." | Coined UI wording. The button is **Quote in chat**. |
| "The open-source workspace where your agent builds the apps you need." | Replaced by "The open-source workspace where you and your agent work side by side." |
| "No code needed." | Replaced by "You ask. Your agent builds it." |
| Steps for AppArmor, keyrings, Git or manual updates | Workarounds for unbuilt features; the site presents a finished app. What a system shows when it can't verify Matter is no workaround, and is on the site ([decisions](decisions.md)). |

## Lines that work

- "No two people work the same way."
- "The open-source workspace where you and your agent work side by side."
- "Ask, and it's built." / "Say what you need. To change it, ask again."
- "Small apps inside Matter, one for each thing you do. Ask for one, or install one someone shared."
- "Quarks can work together, each using what the others know and do."
- "You ask. Your agent builds it."
- "Works with the account you already have: Claude, ChatGPT or Google. Or bring your own models with OpenCode or Pi."
- "Open source, on your own computer, with the agent you choose."
