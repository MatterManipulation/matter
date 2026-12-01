# Security

This page says what Matter protects, what it leaves to you, and how to report a vulnerability. To report one now, go to [Reporting a vulnerability](#reporting-a-vulnerability).

## Where the boundaries are

```mermaid
flowchart TB
    internet["The internet"]
    subgraph tailnet["Your own Tailscale network"]
        devices["Your paired phones and computers"]
        subgraph account["This computer, running as your account"]
            serve["Tailscale Serve"]
            server["Matter's server, listening only inside this computer"]
            window["Matter's window, with every quark's windows inside it"]
            quarks["Quarks' backends"]
            agents["Agents"]
            files["Your files, and Matter's secrets"]
            programs["Any other program you run"]
        end
    end
    internet x-.-x|"Matter opens no way in"| tailnet
    devices -->|"answer as you"| serve
    serve --> server
    window -->|"answers as you"| server
    quarks -->|"may ask you, never answer"| server
    agents -->|"may ask you, never answer"| server
    quarks --> files
    agents --> files
    programs --> files
```

Everything inside "this computer" runs as you and can reach what your account reaches. Matter's boundaries are the arrows into its server: who may answer for you, and who may only ask.

## What Matter does not protect against

- **Matter is not a sandbox.** Agents run with your own account. They reach your files, programs and network as you do.
- **An installed quark is trusted code.** Its backend runs as you. Its window shares Matter's own page, so it can do anything that page can, including answering confirmation cards, changing allowed actions and pairing a device. Install only quarks you trust, as you would any program.
- **Secrets are plain files.** Nothing encrypts them, so any program running as you can read them. On macOS and Linux, Matter makes each one readable by your account alone (mode 0600, in a 0700 folder), and the system's root user can read them too. On Windows, Matter sets no permissions on them: they sit, by default, in Matter's home in your profile folder, which your account and the computer's administrators can read. Matter's endpoint token, which outside agents use, is kept the same way.
- **A paired device is you.** Until you unpair it, it answers confirmation cards and changes allowed actions as you, pairs and unpairs devices, reads the files in Matter's home, and can make this computer restart into an update it already downloaded and verified. What acts on this computer's own screen stays with Matter's window there: the file and folder choosers, opening a file, showing a web page, and the list of other computers this one reaches.
- **Connected computers are one trusted group.** Each computer keeps a key to every computer it added. A device you let into one computer can reach the computers that one added.
- **A Code thread's agent runs the repository's own agent setup.** It starts with the hooks, plugins and MCP servers that the checked-out branch brings, and they run as you. Open a stranger's pull request in a thread with the care you would give to running their code.
- **Your other computers reach this one's local servers.** Some servers accept connections only from programs on the same computer, such as a development server or a database. Another of your computers that added this one can open connections to those ports here, so its Matter window can show your `localhost` pages. A server here that trusts every local connection is reachable from that computer. Matter's own ports are never offered this way, and it stops when that computer is unpaired or Remote access goes off.
- **A quark's server is open to every program on your other computer.** When a quark's window on another of your computers reaches the quark's own server here, Matter opens a port for it on that other computer, reachable by programs there, for as long as the window holds it. That port asks for no password, so any program on that computer reaches the quark's server. The quark's server must check each connection itself. Matter checks none.

## What you can do

- **Check the code before you say yes.** When a device or another computer asks to connect, say yes only when the code on Matter's card matches the code on that device's screen. Any program on this computer can raise a computer's card, so the code is what tells you which computer is asking.
- **Remove a lost device.** Remove it in Settings → Connections. Until then it can answer cards and change allowed actions as you.
- **Watch for a device you did not pair.** A row in Settings → Connections that you did not pair means a program on this computer wrote it into Matter's devices file (`devices.json` in Matter's home). After Matter's next start, that device can answer as you. Remove it, and find what wrote it.

## What Matter defends

- **Matter itself puts nothing on the internet.** Matter's own servers listen only on this computer's internal address (127.0.0.1), which other machines cannot reach. Your other devices reach Matter only through Tailscale Serve, inside your own Tailscale network. Matter runs no Tailscale Funnel, tunnel or relay. If it finds Funnel pointed at itself, it says so and makes no pairing link while Funnel stays on. A quark or an agent runs as you, though, and can open any port, as any program can.
- **Matter reaches your other computers only inside your own network.** When Matter connects to another of your computers, it goes only to addresses inside your Tailscale network. Matter also connects out as any app does, for example to its site for its own updates and to GitHub for quarks.
- **Where answers come from.** Matter takes a card's answer only from its own window or a device you paired. Agents, quarks' backends and the agents of your other computers can put a card to you and cannot answer one. A quark's window is part of Matter's page, so its code can answer any card waiting there: installing a quark means trusting its code.
- **Allowed actions start off.** Each quark's allowed actions start off, and only you turn one on, from Matter's window or a paired device. The one exception is "Let agents see Matter's windows", which starts on.
- **An agent a quark opens to only read starts without its folder's engine configuration.** When a quark opens an agent with access to read only, as Code does to write a pull request's review guide in its checkout, Matter starts its engine without the engine configuration that folder supplies, on Claude, Codex, OpenCode and Pi: its hooks, MCP servers, plugins, extensions and commands don't run because the agent started there. The folder's version control is the exception: the engines run the version-control program there, at the start too, and Git and Mercurial read the repository's own configuration, which can name programs. So a quark opens such an agent only where the repository's metadata is its own, as Code's copies of a repository are. Your own setup outside the folder still loads. Antigravity has no way to do this, so such an agent doesn't start there. This covers the start alone: the agent can still read every file there, what it reads can steer it, and a command it runs with its tools may be one of the folder's files, as its mode allows, more so once you let it change things.
- **What you confirmed is what happens.** For Matter's own actions, such as installing or removing a quark or saving a secret, Matter carries forward the exact item you reviewed. If it changed in the meantime, Matter refuses instead of looking the target up again. Quarks are asked to do the same for their own actions. Matter cannot check that they do.
- **Matter's own updates are signed.** An installed Matter takes an update of itself only when its manifest is signed by one of the release keys built into the app, and every signature it carries by those keys checks. A quark's update from a marketplace you added is different: Matter installs exactly the commit you reviewed, and nothing signs it.
- **Matter's own marketplace is signed.** Its listing pins each official quark to one reviewed commit and carries a signature from a marketplace key built into the app, never the release key. Matter reads no listing that signature doesn't check, and installs or updates an official quark only from the archive of the commit that listing pins, once the archive's size, its sha256 and the files it unpacks to match the pin. A change merged into a quark's repository reaches nobody until its pin is moved and published. An official quark follows the listing under every spelling of its repository's address: Matter refuses any other spelling of it rather than reach it through Git. Someone who takes over Matter's site or its marketplace bucket can withhold the listing or an archive. They can't serve an older listing to take quarks back, since each Matter refuses one signed before the newest it accepted, and they can't ship a quark's code. They can change the titles, summaries and icons the website's Quarks page shows, since that page reads the listing without checking its signature; Matter checks it before it shows or installs anything.
- **Other marketplaces are not signed.** A marketplace you add is a Git repository you chose. Matter installs exactly the commit you reviewed, which the marketplace may pin, and checks a pinned commit's files against its pin. Nothing else vouches for it.

## What counts as a vulnerability

In scope is anything that breaks a boundary under [What Matter defends](#what-matter-defends). For example:

- An agent or a quark's backend answering a card, or turning on an allowed action.
- A confirmed action that acts on something other than what you reviewed.
- A device or computer getting in without your yes.
- Matter's server reachable from outside your Tailscale network, or Matter connecting to one of your computers outside it.
- An agent receiving a pairing link.
- An update of Matter taken without a valid signature from one of the release keys built into the app.
- A quark installed or updated from Matter's own marketplace other than the commit its signed listing pins, from a listing whose signature doesn't check, or from a listing older than one that Matter accepted.
- A flaw in an official quark that lets outside content cross one of these boundaries, such as a web page open in Browser or a file opened in Code answering a card or turning on an allowed action.

Official quarks are the ones Matter comes with and the ones in Matter's own marketplace.

Out of scope:

- Prompt injection alone, when no boundary above is crossed: an agent talked into something it was already able to do.
- Anything a quark you chose to install does as it was written, its window included. A flaw in an official quark that lets outside content cross a boundary is in scope, as above.
- Anything a program already running as you does, such as reading a secret or editing Matter's files.
- Anything a paired device does, since it is you.

Hardening ideas for any of these are welcome as ordinary issues.

## Reporting a vulnerability

Report it privately, with GitHub's "Report a vulnerability" button on the Security tab of [`MatterManipulation/matter`](https://github.com/MatterManipulation/matter/security/advisories/new). This covers Matter and every official quark. Never report a vulnerability in a public issue.

A useful report says:

- Which boundary above it breaks.
- Matter's version, as Settings shows it, and your operating system.
- The steps that show it, against the newest release or `main`.

Matter is a small project. Reports are handled on a best-effort basis, with no promised response time and no bug bounty. Fixes ship in a new release, and only the newest release is supported.
