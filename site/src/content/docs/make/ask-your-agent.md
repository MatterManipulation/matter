---
title: Ask your agent
summary: Ask your agent to build or change a quark.
---

![You ask, the agent builds, Matter installs it and opens its window if it has one, and you ask again to change it](figure:ask-loop)

## Ask for one

Choose **Ask Matter** in Matter's menu, or the + beside the search in **Settings → Quarks**. Say what goes in, what you want to see, and when Matter should tell you something:

```text
A list of my site visits, with the address, the date and what I found. Remind me the day before each one.
```

```text
Check https://example.com every few minutes and tell me when it stops answering.
```

```text
Keep my reading list: title, author, and whether I've finished it. Let agents add books to it.
```

Quarks run while Matter is open. For something the agent should do at set times, ask for a [schedule](/docs/use/agent#send-a-message-on-a-schedule) instead.

## Watch it build

A card hangs from Matter's mark with the step the build is on.

| On the card | Does |
| --- | --- |
| **Cancel** | Stops the build, until it shows **Installing…** |
| **Ask Matter to fix it** | After a failure, puts the problem in Matter's message box for you to send |
| **Dismiss** | Clears that failed install from the card |

When the build finishes, the quark starts and the agent opens its window, if it has one.

## Change it

Ask in the same conversation:

```text
Put the overdue visits first, in red.
```

The agent changes the source and installs it again. What you stored in the quark stays.

> [!NOTE]
> Changing a quark from a marketplace makes it your own copy. Matter asks before it replaces the installed one, and offers the original's updates for your agent to bring in. Your copy keeps the allowed actions you set that it still has under the same name, which Matter's card lists; any new or renamed one starts off.

## Fix one that stopped

Its window and its **Overview** in Settings say what went wrong. **Ask Matter to fix it** puts the problem in the message box. **Start again**, when it shows, restarts the quark.

## Find its files

| Folder in [Matter's folder](/docs/use/data) | Holds |
| --- | --- |
| `workshop/<id>` | The source the agent builds, such as `workshop/site-visits` |
| `quarks/<id>` | The quark's data |

To work on the source yourself, see [Your first quark by hand](/docs/make/first-quark). To share it, ask the agent to publish it to a marketplace you can push to ([Sharing on a marketplace](/docs/make/sharing)).
