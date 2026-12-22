---
title: Skills
summary: Teach agents how you want a kind of work done, and see the skills your quarks give them.
---

A skill is instructions for one kind of work, in a `SKILL.md` file. Agents read one when that work comes up. **Settings → Skills** lists the skills agents get:

| Section | What it holds | Who changes it |
| --- | --- | --- |
| **Your skills** | Skills you wrote, taught or imported, one folder each in `~/.agents/skills` | You, or an agent you ask |
| **Comes with Matter** | The skills of the quarks Matter comes with, and **Building quarks**, the guide agents read before they build or change a quark | Matter's updates |
| **From your quarks** | The skills of the other quarks you have on | Each quark's updates |
| **Only in Claude**, and the same for Codex, OpenCode, Pi and Antigravity | Skills in that agent's own folder, when it has any | You, or an agent you ask |

Open any skill to read it. **When to use** says what work it is for, its instructions follow, and a file tree on the right opens its other files, when it has any. A new conversation always has your latest skills. One already open may keep an older version. **Building quarks** lists its **Topics** instead: open one to read it.

## Teach a skill

1. In **Settings → Skills**, choose **Teach a skill**.
2. Matter's conversation opens with **Teach a skill:** in the message box. Finish the sentence and send it:

   ```text
   Teach a skill: my weekly report. Start with what got done, then what is stuck, then next week's three priorities.
   ```

3. The agent asks what it still needs, then saves the skill in `~/.agents/skills`. It shows under **Your skills**.

## Write one yourself

1. In **Settings → Skills**, choose **New skill**.
2. Give it a name and say when to use it, then choose **Create**.
3. Write the instructions. The preview shows how they read, and **Markdown** lists the formatting you can use.

Changes save as you type. Choose **Done** to go back to reading.

## Import a skill

**Import**, at the top of the page, copies a folder that holds a `SKILL.md` into your skills. It takes the name in its `SKILL.md`, or else the folder's name. Later changes to the folder you chose don't reach the copy.

Matter refuses a folder when:

- it holds no `SKILL.md`;
- its name isn't lowercase letters, numbers and hyphens, 64 at most;
- you already have a skill with that name;
- it holds a link, even one to its own files.

To import a folder with links, copy the linked files into it as real files, then import again.

## Use one agent's skills with all of them

Skills you made in Claude Code or another agent may be in that agent's own folder. Your other computers don't get them, and most other agents don't either. **Only in Claude** lists them at the bottom of the page. Open the section, tick the skills you want and choose **Use with all agents**. Or open one and choose it there.

Matter moves each skill's folder into `~/.agents/skills`. Claude keeps using it through a link. A skill stays where it is when:

- you already have a skill with that name;
- its name isn't lowercase letters, numbers and hyphens, 64 at most;
- it is a link to another folder.

## Change or remove one of yours

Open the skill.

- **Edit** changes the open file. Markdown and plain text can be edited. Scripts, pictures and PDFs can only be viewed.
- **New file…**, under **More actions**, adds the first file beside the instructions. After that the file tree on the right has **New file** and **New folder**, each row has a menu to rename, move or remove it, and you can drag a row into a folder. Removing a folder removes the files in it, after you confirm. If it also holds hidden files or links, which the tree doesn't show, Matter refuses: remove it on the computer instead.
- **Change with an agent** opens Matter's conversation with `Change my skill “…”:` in the message box. Say what to change.
- **Rename…** and **Show in folder** are under **More actions**.
- **Remove skill…**, also there, deletes its folder, after you confirm. When the folder is a link, Matter removes the link and leaves what it leads to. If the skill changed since you opened it, Matter refuses: look at it again first.

If a computer goes away while you edit, you can leave Settings. Open the file again to get your unsaved draft back.

A skill Matter can't read says **Matter can't read this skill**. Ask an agent to fix its `SKILL.md`.

When Claude's own skills folder already holds a skill of the same name, Claude reads that one, and the skill's page says so. Changes here then don't reach Claude.

**Import** and **Show in folder** appear only in Matter on the computer the skills are on, never from your phone or another computer.

## Keep them the same on all your computers

Turn on **Same on all my computers** beside **Your skills**. Matter then copies what you add, change or remove to your other paired computers when they connect. If a skill changed on two of them, the newest change wins. Turning it off leaves every copy where it is. A skill you remove while sharing is off can come back from another computer when you turn sharing on again. So can your skills if they all disappear from one computer at once.

To keep one skill off your other computers, such as one for work, turn on **Only on this computer** on its card, on its page or when you make it. Do this before you turn sharing on, on the computer that has the skill: every other skill there is copied at once. If they already have it, Matter removes it there. You can also ask an agent to keep a skill on this computer. An imported skill may be copied before you turn this on. Your paired computers can still open it in this computer's Settings.

Skills only one agent has are never copied. Choose **Use with all agents** first. A skill also stays on its own computer when it holds a link, is larger than 10 MB, has more than 500 files, or has a name that won't work on every computer. The skill says so.

## A quark's skills

A quark's skill is read-only here. It changes when the quark updates, and agents stop getting it when you turn the quark off. Its page links to the quark's page in Settings. To write skills for a quark you make, see [Skills for your quark](/docs/make/skills).
