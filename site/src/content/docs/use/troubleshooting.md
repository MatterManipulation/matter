---
title: When something goes wrong
summary: The problems you're most likely to meet in Matter, how each one shows, and what fixes it.
---

## macOS or Windows won't open Matter

The first time Matter opens, your system checks who made it. Do the steps below only for a Matter you downloaded from this site.

**On a Mac**, if macOS says Apple could not verify Matter is free of malware:

1. Choose **Done**.
2. Open **System Settings → Privacy & Security**.
3. Under **Security**, next to the line saying Matter was blocked, choose **Open Anyway**, and confirm with your password.

macOS remembers your choice for this copy of Matter.

**On Windows**, if a blue box says **Windows protected your PC**, choose **More info**, check that the app is Matter's installer, and choose **Run anyway**.

## Matter could not start

A box titled **Matter could not start** means Matter quit before showing its window. If it says a file can't be read, Matter's log in [Matter's folder](/docs/use/data) names the file and why. Fix that file or restore it from a backup, then open Matter again.

If only the saved window layout is unreadable, Matter opens anyway and offers **Start with no windows open**.

## A quark failed

Matter's menu names the quark, with **Start again** or **See why**. [When a quark fails](/docs/use/quarks#when-a-quark-fails) covers the rest.

After a Matter update, a quark's windows may say it's getting ready for a while. If that build fails, a card at the top of Matter says why, and the quark's windows offer **Ask Matter to fix it**.

## A quark doesn't notify you

If you declined, turn on **Let … notify you** on the quark's **Overview** in Settings. Quarks' notifications show only inside Matter ([Notifications](/docs/use/notifications)).

## The agent can't start or sign in

| What you see | What to do |
| --- | --- |
| The engine's install failed | Read its last line, then choose **Try again**, or copy its command beside it and run it in a terminal. |
| In **Settings → Providers**: "… didn't start" | Your copy of it didn't say its version. Mend it in your terminal, then choose **Check again**. |
| "Matter couldn't read your terminal's PATH…" | Quit Matter and open it again, or choose **Check again**. |
| Signing in failed | Choose **Try again**. |
| No sign-in page opened | Choose **Open sign-in page**. |
| **Matter's agent stopped** | Choose **Start again**. |
| **Claude is overloaded right now**, or busy (or another engine) | Send again in a little while. |
| **Limit reached** | Matter tries the [fallback model](/docs/use/agent#when-your-plans-limit-is-reached) you chose before, if any. Otherwise, or if it can't take over, it goes on by itself when your plan's limit resets, if the engine said when. |
| **The conversation is too long for Codex: compact it to go on** | Choose the ring in the message box, then **Compact**. |
| The engine is stuck | Choose **Restart Claude** (or the engine's name) in the message box's picker. |
| The engine doesn’t offer a model or option you chose | Choose another where the message box asks. Nothing is sent until you do. |

For more detail, read `logs/_agent.log` in Matter's folder.

## Matter stops responding

A quark's window shares Matter's page, so one that gets stuck stops everything on it, the conversation too. Matter then asks what to do: **Wait** if something is just slow, or **Reload and close quark windows**. Your quarks keep running. Reopen their windows: each keeps its place.

## A marketplace can't be read

For a third-party marketplace in a private Git repository, common Git authentication failures show **Ask Matter to set up access**, which asks Matter's agent to help configure your local Git credentials. Whoever owns the repository still has to grant you access.

## An agent can't see Matter's windows

Pictures need **Let agents see Matter's windows** on in **Settings → Allowed actions**, and Matter on screen. An agent can't take a picture of a window that is minimized or behind another tab.

## An outside agent lost its connection

An agent outside Matter, such as Claude Code in a terminal, reaches it only while Matter runs. Start Matter, then try again from your agent.

## Report a bug

Report bugs in Matter or any official quark in [GitHub issues](https://github.com/MatterManipulation/matter/issues).

## Report a security vulnerability

Never report a vulnerability in a public issue. Report it privately through [GitHub's security advisory form](https://github.com/MatterManipulation/matter/security/advisories/new) for Matter or any official quark, with the boundary it breaks, your Matter version and operating system, and steps to reproduce it.
