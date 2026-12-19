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
    page -- "read a quark's skill, the guide" --> quarks
```

## Rules

- **The folder is the list.** Matter keeps no copy of the person's skills. Each time the list shows or a skill opens, the page reads `~/.agents/skills` again, so what agents wrote meanwhile shows. Hidden entries are never listed.
- **A request names one folder, never a path.** The page sends a skill's folder name (`yourSkillNameSchema`). Main joins it to the skills folder only through `skillFolder`, which refuses `.`, `..` and separators.
- **A removal is of the skill as the person saw it.** Each skill carries a revision: a hash of its link target, if it is a link, and its `SKILL.md`. Removal reads it again and refuses on any difference (`SKILL_CHANGED`).
- **A linked skill loses its link alone.** Removal unlinks a link and never follows it.
- **An import copies only the chosen folder's own files.** Folders and regular files are copied, nothing else. A link inside the folder is skipped, as what it leads to is copied anyway. A link that leads outside the folder, or nowhere, refuses the whole import (`SKILL_LINKS_OUTSIDE`).
- **An import appears whole or not at all.** It takes the `SKILL.md`'s `name`, else the folder's, and the name must meet the Agent Skills standard. It builds in a hidden `.import-<uuid>` folder beside, renames it into place, and removes the hidden folder however it ends.
- **A quark's skill reads as agents read it.** The page and `matter_skill` share `quarkSkill`. The page lists the quarks `skillQuarks` names, the ones whose skills agents get.
- **Import and Show files belong to the computer itself.** The page offers them only in the app on that computer (`useOnTheComputer`): the folder chooser and the file manager are that computer's.

## How it fails

| What goes wrong | What Matter does |
| --- | --- |
| `~/.agents/skills` doesn't exist | Lists no skills. An import makes it. |
| The skills folder can't be read | Fails `SKILLS_UNREADABLE`. The page offers **Try again**. |
| A skill's `SKILL.md` is missing or unreadable, or its link leads nowhere | Lists it as one Matter can't read, never leaves it out. It can still be removed. |
| The skill changed or went since the page read it | Removal fails `SKILL_CHANGED` or `SKILL_GONE`. |
| The chosen folder has no `SKILL.md`, an unusable name, or a name already taken | Import fails `SKILL_NOT_IN_FOLDER`, `SKILL_NAME_UNUSABLE` or `SKILL_EXISTS`. |
| A skill of that name is made while an import copies | The rename fails `SKILL_EXISTS`. An empty folder of that name is the exception: the system's rename replaces it. |
| A quark is turned off or removed while its skill is open | The page says agents don't get the skill now. |

## Where it lives

| Responsibility | Owning files |
| --- | --- |
| Reading, removing, importing | `src/server/person-skills.ts`, `src/server/skills-handlers.ts` |
| What the page and main exchange | `src/contract/skills.ts`, `src/contract/channels.ts` |
| A quark's skill, the quarks agents get | `src/quark-host/matter-tools/quarks.ts`, `src/sdk/session-quarks.ts`, `src/sdk/skill-file.ts` |
| The page | `src/renderer/settings/{SkillsSettings,SkillPage,skill-parts}.tsx`, `src/renderer/styles/skills.css` |
