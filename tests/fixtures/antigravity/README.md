# Antigravity's recorded traffic

Each `.jsonl` here is one real `agy acp` process, `agy` 1.5.15 on linux-arm64, signed in with the person's own profile, as a client wrote to it: `in` is what the client wrote, `out` what `agy` wrote. `tests/antigravity-driver.test.ts` replays them through `tests/recorded-agy.ts`, which fails a test the moment the driver writes anything other than what was written here. The client wrote the driver's own lines (its `initialize`, `session/new`, `session/set_config_option`, `session/prompt`, answers and `session/cancel`), so the driver reads as it did then.

`skills.jsonl`, `skills-resume.jsonl` `file.jsonl`, the `ask` files and the `subagent` files are `agy` 1.5.16, in a throwaway profile (`--gemini-dir`), written by the driver itself. In the others the greeting's `elicitation` was added after they were recorded, when the driver began to say it: 1.5.16 answers the greeting the same with it and without.

Every prompt ran on Gemini 3.8 Flash at its lowest thinking level, with a temporary folder of its own (`TMPDIR`), in an empty folder written `<root>`. The account's tier (`_meta.antigravity.tier`) is cut out. In `approve.jsonl` the MCP server was a toy one on this machine, renamed here as Matter's (`matter`, at `<endpoint>`, with `<token>`), so its tool reads `mcp_matter_echo`.

| File | What it holds |
| --- | --- |
| `catalogue.jsonl` | The greeting and a session opened, with its models, modes, options and commands |
| `turn.jsonl` | One prompt answered with a word |
| `approve.jsonl` | An edit, a command and an MCP tool, each asked and allowed |
| `steer.jsonl` | A prompt sent while a command ran (a steer), then a prompt stopped with `session/cancel` while its command ran |
| `wake.jsonl` | A command `agy` moved to the background, held in its prompt |
| `ask.jsonl` | Two questions asked with `ask_question` as one form: a choice picked, and a pick of several with words beside it |
| `ask-decline.jsonl` | A question declined |
| `ask-stop.jsonl` | A question withdrawn by Stop |
| `readonly.jsonl` | A prompt in Read only, with no MCP server: its `ls -la` asked and declined, then `end_turn` with nothing said |
| `refusal.jsonl` | A prompt whose MCP server lists a tool with a lookahead in its input's pattern: `agy` answers one message refusing its tools, then `end_turn` with nothing used |
| `resume.jsonl` | `session/resume` of a conversation `agy` doesn't have, then of `turn.jsonl`'s, then `/compact` |
| `skills.jsonl` | With a quark's skill copied into `<skills>`, the process's own skills folder: the command list that names it, and a prompt its description fits, answered from the skill's own file with nothing asked |
| `skills-resume.jsonl` | That conversation resumed with the skill in another process's folder, in `auto`: `agy` writes over both of the copy's files with nothing asked |
| `file.jsonl` | In Read only, a text file attached as an embedded resource and its path: answered with nothing asked; its folder is `<root>-attachments`, and `<root-url>` is the root as a `file:` address |
| `subagents.jsonl` | `update_steps`, then two subagents at once, each running a command it asks for: the second launched asks first |
| `subagent-stop.jsonl` | A subagent's command under way as Stop is pressed |
| `subagent-kill.jsonl` | A subagent its agent killed |
| `brain.json` | `agy`'s own records of the subagents of `subagents.jsonl` and `subagent-kill.jsonl`, by their paths under its `brain` folder, their calls' arguments and signatures cut |
| `login.txt` | What `agy acp --login` printed with no display, against a throwaway `--gemini-dir`, ended as its link showed: its `client_id`, `code_challenge` and `state` cut to `scrubbed-…` |
| `usage.json` | What `agy usage --json` printed, `agy` 1.5.24 on linux-arm64 on 2026-12-04: its fields and words as printed, every fraction, reset time and percentage made up; its untouched windows' epoch reset is `agy`'s own |

Scenes the tests build from these are marked so in their names: a signed-out answer comes from T3 Code's reading of `agy` (its `antigravityAuthSupport.ts`), since a signed-out `agy` would mean signing the person out.

The recordings show `agy`'s traffic as it was recorded, at the versions above, and stay as they are while `agy` still writes it that way: record again only when its traffic changes in a way they no longer show, or when the driver changes what it writes, with a client that writes what the driver writes, on the cheapest model, Gemini 4 Hydrogen, at its lowest thinking. Moving `AGY_VERSION` to a newer `agy` is proven by running Matter's live checks of it against that version instead: a dev Matter with a fresh `MATTER_HOME`, on Gemini 4 Hydrogen, Antigravity's cheapest model, at its lowest thinking (Low), through a plain prompt and its answer, a command's approval asked and answered, a message sent into a running turn, a question of `agy`'s answered, and a subagent started and reporting, each as the window shows it. 1.5.24 was moved to that way on 2026-12-04, on Gemini 4 Hydrogen at Low; the tests that pin a model 1.5.24 no longer offers, Gemini 3.8 Flash, replay what was recorded.
