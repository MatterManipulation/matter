# What is not done

Unverified platform paths and known product gaps. (Internal to the repository; not published on the website.)

## Unverified on macOS and Windows

Code paths that run only on macOS or Windows and still need real-machine verification. The update and restore rehearsal passed on all three systems ([releasing](releasing.md#the-first-releases-update-and-restore)).

| What | Where | What verifies it |
| --- | --- | --- |
| Fast test suite (`pnpm test`) on Windows | `tests/host-slice.test.ts`, `tests/window-doc-example.test.ts` | Currently takes ~30 min on Windows 11 and those two files time out; green run needed before adding to Windows CI |
| Real-window tests (`electron` project) on macOS | `tests/*-electron.test.ts` | Passes on Linux under Xvfb; on macOS 16 files fail (Retina zoom/1 px layout diffs, native modal dialogs, non-front windows not painting) |
| Process groups (macOS) and Job Objects / reaping (Windows) | `src/process-group.ts`, `src/job-objects.ts`, `src/home/processes.ts` | Native `processIdentity`/`endProcess` on Windows (running, exited, elevated, Task Manager crash); heavy stop-storm on macOS + Rosetta (`src/rosetta.ts`) |
| Command launch and PTYs on macOS/Windows | `src/quark-host/owned-command.ts`, `command-launcher.ts`, `pty-host.ts` | Command tests on Windows; zsh/fish/macOS shell PTY cases |
| Self-update installers (`.dmg` / `.exe`) and macOS Developer ID signing | `src/updates/installer.ts`, `scripts/mac-signing.ts` | Packaged app updating to a newer Electron; signed/notarized Mac DMG opened on another Mac ([releasing](releasing.md#proving-it-the-first-time)) |
| Dictation native engine, Option key (macOS), C++ runtime message (Windows) | `src/dictation/engine-process.ts`, `src/shell/dictation-keys.ts` | Hold-to-dictate on macOS and Windows |
| OS notifications, login-path Git/npm lookup (macOS), AltGr shortcuts (Windows) | `src/shell/electron-desks.ts`, `src/server/login-path.ts`, `src/shell/web-rules.ts` | Packaged-app notification click, Git install outside terminal on macOS, German layout `@` in a web view on Windows |
| Web surfaces moving between places & `outOfSight` capture on macOS/Windows | `src/renderer/web-pages-engine.ts`, `page-placement.ts`, `page-focus.ts` | `tests/web-surface-electron.test.ts` and Tab focus in packaged builds |
| Engine installers & "Run" on shell code blocks on macOS/Windows | `src/agent/engines.ts`, `src/quark-host/matter-calls.ts` | Fresh engine installs (Claude verified on Win11 x64); shell-block Run in zsh, fish, PowerShell |
| macOS CI quirks (`matter-start-electron.test.ts`) | `tests/matter-start-electron.test.ts` | Reopen-size and hide-before-quit checks skipped on hosted macOS runners (pass on Linux CI and local Macs) |

## Known gaps

| What | Current state |
| --- | --- |
| Idle quark process stopping | [quark-contract.md](quark-contract.md#quark-contract) allows stopping idle backends, but every enabled quark currently stays running (~108 MiB warm each) until multi-quark memory is measured |
| Home format migration writer & bridging download | Alpha ships the reader, restorer, and refusal boxes (`src/home/migrating.ts`, `restore.ts`); the migration writer and a download page offering the previous release's bridging installer (`#get?home=<format>&opens=<min>-<max>`) ship before `MIN_HOME_FORMAT` rises ([updates](architecture/updates.md#frozen-from-the-first-public-release)) |
| Update feed rollback & expiry | No persisted highest-version floor (after fallback and pruning, an older signed release can look new again) and no signed expiry on `latest.json` (a frozen valid feed goes unnoticed; the 7-day notice only catches unreachable or invalid feeds) |
| Windows code signing | Windows installer is unsigned; SmartScreen prompts **More info → Run anyway** |
| macOS camera & location entitlements in Browser | `NSCameraUsageDescription` / `NSLocationUsageDescription` are not declared yet, so macOS refuses both in web views |
| Multi-computer updates & quark installs | Cross-computer release updates and `UpdateAllSheet` have not been exercised end-to-end between two packaged Matters on a tailnet |
| Backpressure on input-backed live state & dictation IPC | State-with-input frames (`src/quark-host/rpc.ts`) and dictation child IPC are unbounded; high-rate quarks currently push counters and pull bounded pages |
| `tar` 7 advisories in packaging/npm | Matter's own code uses `tar` 8; `electron-builder`, `node-gyp`, and bundled `npm` still carry `tar` 7 (listed in `pnpm-workspace.yaml` `auditConfig`) |
| Marketplace on phone | Shows "Open the Marketplace from Matter on the computer." until keyed by computer |
| `App.tsx` per-part atom reads | `MatterWorkspace` still subscribes to shell atoms at the top level rather than per sub-component |
