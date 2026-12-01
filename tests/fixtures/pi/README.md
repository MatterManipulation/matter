# Pi's recorded traffic

Each `.jsonl` here is one real Pi process as Matter's Pi driver spoke to it: `in` is what the driver wrote, `out` what Pi wrote, `exit` how Pi ended when it ended on its own. `tests/pi-driver.test.ts` replays them through `tests/recorded-pi.ts`, which fails a test the moment the driver writes anything other than what it wrote here.

They were recorded with Pi 1.5.0, the release binary for linux-arm64 (`pi-linux-arm64.tar.gz` of Pi's GitHub release, the version `src/agent/drivers/pi-engine.ts` pins), by:

```sh
node tests/fixtures/pi/record.ts <path to that release's pi binary>
```

The folders it works in hold a project extension, and Pi trusts them: every recording shows it doesn't load. Pi talks to `model.mjs`, a scripted OpenAI-compatible model on this machine, so recording needs no account and costs nothing; Pi itself, its tools, its session files and Matter's gate are all real. Paths and the model's port are written as `<root>`, `<gate>`, `<pi>` and `<model>`.

Record again when the pinned Pi changes, or when the driver changes what it writes.

`steer-joined.jsonl`, `steer-stop.jsonl` and `steer-late.jsonl` are the steering scenes: a steer Pi reads after an allowed command, one Stop takes back while the model answers, and one that reaches Pi as its turn ends, which Pi hands back and Matter sends as a turn of its own. Record them alone with:

```sh
node tests/fixtures/pi/record.ts <pi binary> steer
```

`quark-tools.jsonl` is the earlier direct-exposure recording. `quark-search.jsonl` records Pi's real MCP adapter and gate against a dev Matter with `tests/fixtures/call-lines` installed and its Arrange permission on. It moves c2 to Testing, then reads the board. The scripted model searches by the tool's description when it is not declared, then selects the loaded tool by its parameter schema's original identity. Pi chooses the sanitized, hashed name itself. `record.ts` writes the deferred recording; the direct one is kept for comparison in every mode. Record it alone with:

```sh
node tests/fixtures/pi/record.ts <pi binary> <dev Matter home>
```

The gate tests execute today's gate source with the endpoint's listed schemas, and the driver tests replay those dialogs through today's driver and session policy. Restoring the old gate's name slicing breaks both, even though the saved recording carries the correct original identities.
