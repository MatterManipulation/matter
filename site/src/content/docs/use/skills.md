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

Open any skill to read it. **When to use** says what work it is for, its instructions follow, and a file tree on the right opens its other files, when it has any. Agents get a change in their next conversation. **Building quarks** lists its **Topics** instead: open one to read it.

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

## Change or remove one of yours

Open the skill.

- **Edit** changes the open file. Markdown and plain text can be edited. Scripts, pictures and PDFs can only be viewed.
- **New file…**, under **More actions**, adds the first file beside the instructions. After that the file tree on the right has **New file** and **New folder**, each row has a menu to rename, move or remove it, and you can drag a row into a folder. Removing a folder removes the files in it, after you confirm. If it also holds hidden files or links, which the tree doesn't show, Matter refuses: remove it on the computer instead.
- **Change with an agent** opens Matter's conversation with `Change my skill “…”:` in the message box. Say what to change.
- **Rename…** and **Show in folder** are under **More actions**.
- **Remove skill…**, also there, deletes its folder, after you confirm. When the folder is a link, Matter removes the link and leaves what it leads to. If the skill changed since you opened it, Matter refuses: look at it again first.

A skill Matter can't read says **Matter can't read this skill**. Ask an agent to fix its `SKILL.md`.

When Claude's own skills folder already holds a skill of the same name, Claude reads that one, and the skill's page says so. Changes here then don't reach Claude.

**Import** and **Show in folder** appear only in Matter on the computer the skills are on, never from your phone or another computer.

## Keep them the same on all your computers

Turn on **Same on all my computers** beside **Your skills**. Matter then copies what you add, change or remove to your other paired computers when they connect. If a skill changed on two of them, the newest change wins. Turning it off leaves every copy where it is.

A skill stays on its own computer when it holds a link, is larger than 10 MB, has more than 500 files, or has a name that won't work on every computer. The skill says so.

## A quark's skills

A quark's skill is read-only here. It changes when the quark updates, and agents stop getting it when you turn the quark off. Its page links to the quark's page in Settings. To write skills for a quark you make, see [Skills for your quark](/docs/make/skills).
