# The person's skills, in Settings

Settings → Skills shows the person the skills agents get. Their own skills are listed, imported and removed there. The skills of their quarks, and the guide agents read before building a quark, can only be read. How skills reach an engine is on [An agent's tools, skills, cards and MCP Apps](agent-tools.md).

```mermaid
flowchart LR
    page["Settings → Skills"]
    main["PersonSkills (main)"]
    folder["~/.agents/skills<br/>one folder, or link, per skill"]
    quarks["Quarks agents get<br/>(skillQuarks)"]
    agents["Agents"]
    page -- "list, remove, import" --> main
    main --> folder
    agents -- "write and change files" --> folder
    page -- "list quarks' skills, read one, the guide" --> quarks
```

## Rules

- **The folder is the list.** Matter keeps no copy of the person's skills (when [sharing across computers](skills-sync.md) is on, `<home>/skills-sync.json` keeps only content hashes, versions and removals). Each time the list shows or a skill opens, the page reads `~/.agents/skills` again, so what agents wrote meanwhile shows. Hidden entries are never listed.
- **A request names one folder, never a path.** The page sends a skill's folder name (`yourSkillNameSchema`). Main joins it to the skills folder only through `skillFolder`, which refuses `.`, `..` and separators.
- **A removal is of the skill as the person saw it.** Each skill carries a revision: a hash of its link target, if it is a link, and its `SKILL.md`. Removal reads it again and refuses on any difference (`SKILL_CHANGED`).
- **A linked skill loses its link alone.** Removal unlinks a link and never follows it.
- **An import copies only folders and regular files, and refuses any link.** A link anywhere in the chosen folder refuses the whole import (`SKILL_HOLDS_LINKS`), wherever it leads: a copy without it would break whatever names its path. The chosen folder itself may be reached through a link.
- **An import appears whole or not at all.** It takes the `SKILL.md`'s `name`, else the folder's, and the name must meet the Agent Skills standard. It builds in a hidden `.import-<uuid>` folder beside, renames it into place, and removes the hidden folder however it ends.
- **Quarks' skills come from main, never the window's state.** The window's manifests carry no skills (`wireManifest`). The page asks main (`matter.skills.quarks`), which lists the skills of the quarks `skillQuarks` names, the ones whose skills agents get, from its own manifests. The page asks again when Settings shows and when those quarks change, and joins each row to its quark by installation.
- **A personal skill stays native.** When file access fails, agents in Matter can call `matter_skill({ personal: "<folder name>" })` for just the body of `SKILL.md`. The tool trusts the configured skills root, lists only visible folders, and rejects links to folders or files and multiply linked files. Outside MCP clients get only quark skills.
- **A quark's skill reads as agents read it.** The page and `matter_skill` share `quarkSkill`. The guide's topics are listed, and each is read only when it opens, as `matter_quark_guide` reads it.
- **Claude may read another skill of the same name.** As the list is read, main checks Claude's skills folder (`claudeSkillsDir`, with main's environment, which the agent process shares). An entry of the skill's name that leads somewhere else than the person's folder is Claude's own: Claude reads it, and Matter never links over it (`syncClaudeSkills`). The skill's page says so.
- **Import and Show files belong to the computer itself.** The page offers them only in the app on that computer (`useOnTheComputer`): the folder chooser and the file manager are that computer's.

## How it fails

| What goes wrong | What Matter does |
| --- | --- |
| `~/.agents/skills` doesn't exist | Lists no skills. An import makes it. |
| The skills folder can't be read | Fails `SKILLS_UNREADABLE`. The page offers **Try again**. |
| A skill's `SKILL.md` is missing or unreadable, or its link leads nowhere | Lists it as one Matter can't read, never leaves it out. It can still be removed. |
| The skill changed or went since the page read it | Removal fails `SKILL_CHANGED` or `SKILL_GONE`. |
| The chosen folder has no `SKILL.md`, an unusable name, a name already taken, or a link | Import fails `SKILL_NOT_IN_FOLDER`, `SKILL_NAME_UNUSABLE`, `SKILL_EXISTS` or `SKILL_HOLDS_LINKS`. |
| A skill of that name is made while an import copies | The rename fails `SKILL_EXISTS`. An empty folder of that name is the exception: the system's rename replaces it. |
| A quark is turned off or removed while its skill is open | The page says agents don't get the skill now. |
| Main can't answer the quarks' skills | The list says why, with **Try again**. |
| A guide topic the page asks for is gone | Fails `GUIDE_TOPIC_UNKNOWN` in that topic's row. |

## Where it lives

| Responsibility | Owning files |
| --- | --- |
| The skills folder; reading, removing, importing | `src/sdk/person-skills-folder.ts`, `src/server/person-skills.ts`, `src/server/skills-handlers.ts` |
| Claude's skills folder | `src/agent/drivers/claude-skills.ts` |
| What the page and main exchange | `src/contract/skills.ts`, `src/contract/channels.ts` |
| A quark's skill, the quarks agents get | `src/server/quark-skill-listings.ts`, `src/quark-host/matter-tools/quarks.ts`, `src/sdk/session-quarks.ts`, `src/sdk/skill-file.ts` |
| The page | `src/renderer/settings/{SkillsSettings,SkillPage,skill-parts,GuideRow}.tsx`, `src/renderer/styles/skills.css` |
