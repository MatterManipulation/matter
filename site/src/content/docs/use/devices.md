---
title: Use Matter on another device
summary: Open your Matter from your phone or another computer, over your own Tailscale network.
---

![Matter's app on your device reaches Matter on your computer through Tailscale Serve](figure:another-device)

Your Matter keeps running on your computer, and a device of yours opens it in Matter's app. [Tailscale](https://tailscale.com) carries it: it joins your devices into a private network. If you share that network with other people (a family's, a company's), they can reach Matter's address but not get in: only a device you pair does. A paired device can do everything you can in Matter, so pair only devices that are yours.

Matter's iPhone app is coming soon. Its Android app is a download on [the home page](/#get) once a release offers it ([Install](/docs/start/install#android)). The steps for a phone below need Matter's app on the phone; connecting two computers works today.

## Set it up, once

1. Install [Tailscale](https://tailscale.com/download) on the computer and on the device, and sign in to the same account on both.
2. In Tailscale's admin console, under [DNS](https://login.tailscale.com/admin/dns), turn on MagicDNS and HTTPS Certificates.
3. Open **Settings → Connections** in Matter. It says what is left to do. Then turn on **Remote access**.

Under the switch, Matter offers what can be pressed for the step that is left: **Get Tailscale** or **Open Tailscale's admin console**, and **Ask Matter to set it up**. Asked, Matter's agent runs what it can on the computer and tells you what only you can do, such as signing in to Tailscale; it turns the switch on only once you say yes.

The computer is ready when the switch is on and the address shows under its name. Matter keeps it on: as it starts it opens itself to your devices again, if Tailscale is running then, and as you quit it closes. If Matter is ended any other way (a crash, the power going), it stays open until Matter has started and been quit again. Turn the switch off and your devices can't reach Matter until you turn it on again; they stay paired.

If it says Matter's address is open to the internet through Tailscale Funnel, nothing can be paired until Funnel is off: run the command under it, as below. Funnel shares a Tailscale address with everyone on the internet, which Matter's never should be.

Every Matter uses the same address on your Tailscale network, so only one Matter on a computer can be open to your devices. If another one already is, the switch says so: turn it off in that one first. If another program uses that address, the switch gives the command that frees it. If Matter can't tell what uses it, it leaves it alone and offers **Try again**.

If it says "Tailscale didn't allow it" over a command, copy the command, open a terminal on the computer (Terminal on a Mac), paste it and press Return. On Linux, Tailscale lets only root or its operator do this: put `sudo` before the command. Matter then can't turn that forward off either, as it quits or at the switch: it stays until you run the command the page shows for turning it off, with `sudo` too.

## Pair a phone

1. In **Settings → Connections**, press **Pair a phone**. It is available once the switch is on.
2. Scan the code with Matter's app on your own device, or copy the link and paste it into Matter on that device. Don't send the link or a picture of the code to anyone: whoever opens it can use Matter as you.
3. The device shows a code of four digits.
4. On the computer, Matter asks **Pair this device?** with the same code. If the codes match and it is your device, press **Pair**. Matter opens on the device.

You can also ask Matter's agent to pair a phone or another computer. Matter's window then shows the code to scan, with nothing to copy: scan it with your own device, and press **Pair** on the card as above. The agent is only told the device's name, or that none was paired; closing that sheet ends its code.

A link works once, for five minutes, or until you make a new one. If you press **Refuse**, or don't answer within two minutes, the device isn't paired and the link no longer works.

## Pair Matter's app on a phone

1. In **Settings → Connections** on the computer, press **Pair a phone**.
2. In Matter's app, press **Scan the code** and point the phone at it. Allow camera access if asked, or press **Paste a link instead**.
3. The app shows a code of four digits. On the computer, Matter asks **Pair this device?** with the same code. If the codes match, press **Pair**.
4. The app gets Matter from the computer and opens it.

To add another computer, open **Settings → Connections** in the app and press **Add a computer**.

## Connect two computers

1. On the computer you want to open, turn on **Remote access** in **Settings → Connections**.
2. On the other computer, press **Add a computer** in **Settings → Connections**. Under **On your Tailscale network** it lists your computers there that run Matter. Press **Add** by the first one.
3. The first computer asks **Let <name> open <this computer>?** with four digits. Check that both show the same digits, and press **Allow** there.

Only computers signed in to your own Tailscale account are listed. Someone else on your network can make the card appear, but only **Allow** lets a computer in. If the computer isn't listed, make a link there with **Pair a phone** and **Copy link**, then paste it under the list and press **Add**.

Each computer has a card under **Computers**. Press its icon tile on **This computer** or any connected computer's card to pick its icon. **Disconnect** ends this computer's connection to it, and it stays paired; **Connect** opens it again. On the card of a computer that can only open this one, **Connect** asks that computer, as **Add** does. In a connected computer's **…** menu, **Rename…** renames that computer in place and **Change icon…** opens the same icon picker, from another computer or a phone. **Revoke access** unpairs it so it can't open this one, and **Allow access** lets it open this one, with nothing to press there. **Remove** ends both.

With Settings at another computer, **Settings → Connections** shows that computer's **Remote access** and, under **Devices**, every phone and computer it lets in, each with **Remove**. The computer you sit at has none. Your computers are listed at the computer you sit at.

Your agents can also work on another connected computer by name: list or call its quarks, install a quark after you approve the card on that computer, take a screenshot while **Let agents see Matter's windows** is on there, change its look while **Change Matter's look** is, or start a helper there ([What agents get](/docs/connect/what-agents-get#matters-tools)).

## Open Matter again

The device stays paired until you remove it. One that hasn't opened Matter for 400 days is unpaired: pair it again. **Settings → Connections** says when each device was last used.

When the device says "Reconnecting…", Matter isn't running on the computer, or the computer is asleep or off your Tailscale network.

## On the computer only

On a device, each of these says it is done in Matter on the computer:

| What | Why |
| --- | --- |
| Choosing a file or a folder, opening one in its app | The chooser and the app are on the computer. |
| Web pages a quark shows, such as Browser's | Matter's window on the computer draws them. |
| Dictation | It listens through the computer's microphone. |
| Updating Matter | It happens in the app on the computer. |

## Remove a phone

Press **Remove** by the phone in **Settings → Connections**, on the computer or on the phone itself. It can't open Matter again until you pair it again. What Matter's phone app kept of conversations on it goes the next time it tries the computer, or after seven days.

## If you lose a device

1. Remove it in **Settings → Connections**, in Matter on the computer or on another paired device. Matter's phone app keeps the last messages of the conversations you opened on it for seven days: whoever holds the phone unlocked can read them until the app next tries the computer, or those seven days end.
2. Away from the computer, remove it from your Tailscale network in Tailscale's [admin console](https://login.tailscale.com/admin/machines).
3. Then look for phones and computers in **Settings → Connections** that you don't know, and remove them too.

## Good to know

Any program running as you on the computer could add a device without asking you. It shows in **Settings → Connections** as a phone or a computer you didn't pair: remove it.
