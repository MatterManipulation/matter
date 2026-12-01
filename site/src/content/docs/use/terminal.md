---
title: Terminal
summary: Your shells in Matter, and the commands agents propose at your prompt, which run only when you say.
---

Terminal is one of Matter's official quarks: install it from **Marketplace**. Each terminal runs your own shell, with your startup files, and keeps running while its window is closed. The sidebar lists them, running ones first.

| To | Do this |
| --- | --- |
| Open a terminal | ⌘K (Ctrl+K on Windows and Linux, outside a terminal), then **New terminal**. |
| Split one | Right-click it, then **Split right** or **Split down**. |
| Find in its scrollback | Right-click it, then **Find…**. |
| Open a link or a file path | ⌘-click it (Ctrl-click on Windows and Linux). |
| Type a file's path | Drop the file on the terminal. |
| Copy a command or its output, or run it again | Hover the mark beside the command. |

## Commands agents propose

![An agent proposes a command at your prompt; you run, edit or deny it; the agent hears how it went](figure:terminal-proposal)

An agent never types into your terminal. It proposes one command, with its reason, on a card at your prompt and in its conversation:

- **Run** types it into your shell, once the shell is back at its prompt.
- **Edit** lets you change it first. Enter, or **Run edited**, runs your version.
- **Deny…** tells the agent no, with your reason if you give one.

The agent hears what ran, its exit status and the end of its output.

## Run a code block from a chat

A finished block of shell commands in an agent's answer has **Run** while Terminal is on and is the only quark that runs commands. A block in a message, yours or one sent to the agent, has none. It opens a new terminal in that conversation's folder and runs the block there. When it can't, the block says why.

## When a terminal ends

Terminals end when Matter quits or their shell exits. An ended one keeps its last screen and says how it ended, such as **Failed (code 1)**. **Start again** opens a new shell in the same folder. The sidebar keeps them under **Ended**, with **Remove ended terminals**.

## What agents may do

Terminal's two [allowed actions](/docs/use/requests#allowed-actions) start off:

| Allowed action | Lets agents |
| --- | --- |
| **Open terminals and suggest commands for you to run** | Propose commands, list your terminals, and open a new one, which asks you first. |
| **Read your terminals** | Read what a terminal shows and how its commands ended. |
