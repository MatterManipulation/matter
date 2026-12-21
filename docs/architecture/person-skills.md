# The person's skills, in Settings

Settings → Skills shows the person the skills agents get. People can create, import, edit, rename and remove their own skills there. The skills of their quarks, and the guide agents read before building a quark, can only be read. How skills reach an engine is on [An agent's tools, skills, cards and MCP Apps](agent-tools.md).

```mermaid
flowchart LR
    page["Settings → Skills"]
    main["PersonSkills (main)"]
    folder["~/.agents/skills<br/>one folder, or link, per skill"]
    own["Each agent's own skills folder"]
    quarks["Quarks agents get<br/>(skillQuarks)"]
    agents["Agents"]
    page -- "browse, edit, import, remove" --> main
    main --> folder
    main -- "list, edit, move to every agent's" --> own
    agents -- "write and change files" --> folder
    page -- "list quarks' skills, read one, the guide" --> quarks
```

## Rules

- **The folder is the list.** The working files live in `~/.agents/skills`. When [sharing across computers](skills-sync.md) is on, `<home>/skills-sync.json` keeps content hashes, versions and removals. Each time the list shows or a skill opens, the page reads `~/.agents/skills` again, so what agents wrote meanwhile shows. Hidden entries are never listed.
- **A missing copy can come back.** Skills removed while sharing was off can return when it turns on. The same holds if the skills folder is missing or none of its two or more tracked skills are there. When sharing turns on, a changed skill takes its version from its latest file time, ahead of its last shared version. Before sync replaces or removes a skill it checks the copy it moved aside.
- Sharing copies files and skips empty folders.
- **An agent's own skills are apart.** Each agent also has a skills folder of its own (`src/agent/drivers/*-skills.ts`), which follows the agent's own variables. Most others don't read it: OpenCode reads Claude's `~/.claude/skills` too. Skills there are the person's too, marked `only`, and the same code reads and changes them over that folder. Left out are hidden entries, folders with no `SKILL.md`, and any skill that leads to one in `~/.agents/skills` or that one there leads to: every agent already gets those. They never take part in sharing.
- **Giving one to all agents is a rename.** `giveToAll` moves the folder into `~/.agents/skills`, never over a name already there, and refuses a link, a name outside the Agent Skills standard, and a skill whose revision changed. Each refusal leaves that skill where it is while the others move. Claude doesn't read `~/.agents/skills`, so its skill is linked back in the same step (`linkClaudeSkill`), or moved back when the link fails.
- **Requests identify a skill and a file within it.** The page sends a skill's folder name (`personalSkillSchema`), with `only` for one in an agent's own folder. Main joins it to that folder only through `skillFolder`, which refuses `.`, `..` and separators. File paths are relative to that skill. The tree and file reader skip links. For a quark the page names the quark and its declared skill.
- **A skill opens for reading, and an empty file for writing.** A new skill or file so opens with the cursor in it. A skill with more than one file shows them as a tree in the panel after the page (`SkillPanel`), `SKILL.md` first as **Instructions**. The Settings sidebar stays as it is. The page offers Edit for the person's Markdown and text. It shows scripts as code and previews pictures and PDFs. Skills that come with Matter or a quark have no editing or file management controls. This does not change file permissions on disk.
- **Each save carries the last revision read or saved.** The editor sends one save at a time. A refusal keeps the draft open for retry or discard. When the file changed elsewhere, **Keep mine** saves the draft over it, against the revision it has then. Changing page or computer and closing Settings wait for the pending edit while the computer is connected. If it goes away, Settings can leave the file and keeps the draft for when it opens again. While an edit is unsaved, the window keeps the current draft in local storage by computer, skill and file. Reopening offers a retry against the original revision. Saving or discarding clears the draft. If storage is unavailable or full, it lasts only while the window stays open.
- **A folder moves and goes whole.** Its revision covers every visible file in it, so a move or removal refuses when anything there changed since the tree was read (`SKILL_FILE_CHANGED`). A removal also refuses a folder holding hidden files or links, which the tree leaves out (`SKILL_FOLDER_HOLDS_HIDDEN`).
- **A removal is of the skill as the person saw it.** Each skill carries a revision: a hash of its link target, if it is a link, and its `SKILL.md`. Removal reads it again and refuses on any difference (`SKILL_CHANGED`).
- **A linked skill loses its link alone.** Removal unlinks a link and never follows it.
- **An import copies only folders and regular files, and refuses any link.** A link anywhere in the chosen folder refuses the whole import (`SKILL_HOLDS_LINKS`), wherever it leads: a copy without it would break whatever names its path. The chosen folder itself may be reached through a link.
- **An import appears whole or not at all.** It takes the `SKILL.md`'s `name`, else the folder's, and the name must meet the Agent Skills standard. It builds in a hidden `.import-<uuid>` folder beside, renames it into place, and removes the hidden folder however it ends.
- **Quarks' skills come from main, never the window's state.** The window's manifests carry no skills (`wireManifest`). The page asks main (`matter.skills.quarks`), which lists the skills of the quarks `skillQuarks` names, the ones whose skills agents get, from its own manifests. The page asks again when Settings shows and when those quarks change, and joins each row to its quark by installation.
- **A personal skill stays native.** When file access fails, agents in Matter can call `matter_skill({ personal: "<folder name>" })` for just the body of `SKILL.md`. The tool trusts the configured skills root, lists only visible folders, and rejects links to folders or files and multiply linked files. Outside MCP clients get only quark skills.
- **The guide opens a topic at a time.** The guide's topics are listed, and each is read only when it opens, as `matter_quark_guide` reads it.
- **Claude may read another skill of the same name.** As the list is read, main checks Claude's skills folder (`claudeSkillsDir`, with main's environment, which the agent process shares). An entry of the skill's name that leads somewhere else than the person's folder is Claude's own: Claude reads it, and Matter never links over it (`syncClaudeSkills`). The skill's page says so.
- **Import and Show in folder belong to the computer itself.** The page offers them only in the app on that computer (`useOnTheComputer`): the folder chooser and the file manager are that computer's.

## How it fails

| What goes wrong | What Matter does |
| --- | --- |
| `~/.agents/skills` doesn't exist | Lists no skills. Creating or importing one makes the folder. |
| The skills folder can't be read | Fails `SKILLS_UNREADABLE`. The page offers **Try again**. |
| A skill's `SKILL.md` is missing or unreadable, or its link leads nowhere | Lists it as one Matter can't read, never leaves it out. It can still be removed. |
| A skill’s instructions cannot be read as UTF-8 | Renaming fails `SKILL_NOT_TEXT` and leaves the file where it is. |
| The skill changed or went since the page read it | Removal fails `SKILL_CHANGED` or `SKILL_GONE`. |
| The chosen folder has no `SKILL.md`, an unusable name, a name already taken, or a link | Import fails `SKILL_NOT_IN_FOLDER`, `SKILL_NAME_UNUSABLE`, `SKILL_EXISTS` or `SKILL_HOLDS_LINKS`. |
| A skill of that name is made while an import copies | The rename fails `SKILL_EXISTS`. An empty folder of that name is the exception: the system's rename replaces it. |
| An agent's own skills folder can't be read | Logs a warning and lists none from it: the agent can't read them either. |
| An agent's folder is on another disk than `~/.agents/skills` | The move fails `SKILL_NOT_GIVEN_TO_ALL`. The skill stays where it was. |
| A quark is turned off or removed while its skill is open | The page says agents don't get the skill now. |
| Main can't answer the quarks' skills | The list says why, with **Try again**. |
| A guide topic the page asks for is gone | Fails `GUIDE_TOPIC_UNKNOWN` in that topic's row. |

## Where it lives

| Responsibility | Owning files |
| --- | --- |
| The skills folder; reading, removing, importing | `src/sdk/person-skills-folder.ts`, `src/server/person-skills.ts`, `src/server/skills-handlers.ts` |
| Browsing and saving | `src/server/skill-files.ts`, `src/server/skill-frontmatter.ts`, `src/renderer/shell/unsaved.ts` |
| Each agent's own skills folder | `src/agent/drivers/{claude,codex,opencode,pi,antigravity}-skills.ts`, `src/agent/drivers/engine-folder.ts` |
| What the page and main exchange | `src/contract/skills.ts`, `src/contract/channels.ts` |
| A quark's skill, the quarks agents get | `src/server/quark-skill-listings.ts`, `src/quark-host/matter-tools/quarks.ts`, `src/sdk/session-quarks.ts`, `src/sdk/skill-file.ts` |
| The page | `src/renderer/settings/{SkillsSettings,OnlyIn,SkillPage,SkillFiles,SkillDocumentView,SkillEditor,skill-parts,GuidePage,GuideRow}.tsx`, `src/renderer/settings/use-skill-draft.ts`, `src/renderer/styles/{skills,skill-document}.css` |
