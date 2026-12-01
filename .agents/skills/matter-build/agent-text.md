# Agent-facing text

Applies to `MATTER_INSTRUCTIONS`, `matter_quark_guide`, tool descriptions and schemas, failure guidance, quark skills and messages sent to agents. Working in Matter should feel like second nature. `AGENTS.md` (Guides and docs) applies first.

- **Every line costs every session.** Instructions carry only what changes an agent's first move; the guide's index routes to topics read when needed. State each fact once where the choice happens, or leave it to the build error.
- **One tool, one job.** Split distinct modes into two tools; keep a family of acts a person calls one thing as one tool. Descriptions say what a tool is for and when to use it in at most two sentences and 240 bytes (checked by the kit); field meanings go in the schema.
- **Each text has its job.** Failure recovery travels in `guidance` (`agentGuidance` when an agent's step differs, since people never see commands, paths or tool output); workflows, limits and recovery tables live in the quark's guide.
- **Approval line (`describe`):** act first, item by name and never ID, then what changes ("Move Launch to Done", "Replace Launch's notes (3 lines, now 5)"). One line, no "the agent wants to", nothing the tool's title already says, and omit it when it adds nothing.
- **Progressive.** Use list-then-read tools and load skill bodies on demand. Paginate answers that can outgrow the limit (long lists, logs, diffs) with next-page instructions where seamless; return single items whole, or note truncation.
- **Lean results.** Return only what the agent acts on, once per answer, with no field repeated across items and no echoed input.
- **Honest guidance.** State what Matter knows for sure and point to evidence (report, log) in a clause. For inferred causes, describe what happened and point to evidence rather than prescribing a guessed fix. Never promise a reply, wake-up or result the code does not deliver.
- **Verify with a real agent.** In a separate `MATTER_HOME`, give Matter's agent a plain request with only the guide, inspect `<home>/agent/transcript.jsonl`, and fix what it had to guess. Judge on a state-of-the-art model; tune nothing in the kit or guide for a small model.
- **Holds up among other prompts.** Matter's agent starts alongside the person's own plugins and instructions, and some engines keep only initial instructions. Keep instructions short and put mid-session rules in tool descriptions and failure guidance too.
- **The person's words, passed on.** Keep developer vocabulary (Git verbs, paths, codes, formats) for the agent's own work, while instructing it to explain outcomes and next steps to people in plain words.
- **Host's voice.** Speak as the host giving context, never phrased like an injected user turn or a warning to distrust what follows.
- **Direction, not recipes.** Give taste, workflow and traps rather than scripts for one case.
