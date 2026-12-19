---
title: Skills
summary: Teach agents how you want a kind of work done, and see the skills your quarks give them.
---

A skill is instructions for one kind of work, in a `SKILL.md` file. Agents read one when that work comes up. **Settings → Skills** lists the skills agents get:

| Section | What it holds | Who changes it |
| --- | --- | --- |
| **Your skills** | Skills you taught or imported, one folder each in `~/.agents/skills` | You, through an agent or its files |
| **Comes with Matter** | The skills of the quarks Matter comes with, and **Building quarks**, the guide agents read before they build or change a quark | Matter's updates |
| **From your quarks** | The skills of the other quarks you have on | Each quark's updates |

Open any skill to read **When agents use it** and **What it tells them**. Agents get a change in their next conversation. **Building quarks** lists its **Topics** instead: open one to read it.

## Teach a skill

1. In **Settings → Skills**, choose **Teach a skill**.
2. Matter's conversation opens with **Teach a skill:** in the message box. Finish the sentence and send it:

   ```text
   Teach a skill: my weekly report. Start with what got done, then what is stuck, then next week's three priorities.
   ```

3. The agent asks what it still needs, then saves the skill in `~/.agents/skills`. It shows under **Your skills**.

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

- **Change it with an agent** opens Matter's conversation with `Change my skill “…”:` in the message box. Say what to change.
- **Show files** shows its folder.
- **Remove** deletes its folder, after you confirm. When the folder is a link, Matter removes the link and leaves what it leads to. If the skill changed since you opened it, Matter refuses: look at it again first.

A skill Matter can't read says **Matter can't read this skill**. Ask an agent to fix its `SKILL.md`.

When Claude's own skills folder already holds a skill of the same name, Claude reads that one, and the skill's page says so. Changes here then don't reach Claude.

**Import** and **Show files** appear only in Matter on the computer the skills are on, never from your phone or another computer.

## A quark's skills

A quark's skill is read-only here. It changes when the quark updates, and agents stop getting it when you turn the quark off. Its page links to the quark's page in Settings. To write skills for a quark you make, see [Skills for your quark](/docs/make/skills).
