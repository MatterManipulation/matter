# Quarks that use each other, and gluons

One [quark](../glossary.md#quark) can call another's methods through its build-time [contract package](../glossary.md#contract-package) and hold another's live items ([gluons](../glossary.md#gluon)). [Main](../glossary.md#main) mediates every call, state follow, and gluon description; owners always draw their own gluons.

```mermaid
flowchart TB
    P["The provider's process"]
    CP["Its contract package<br/>public/, matter/contract"]
    C["The consumer's process"]
    M["Matter (main)"]
    P -.->|"ships"| CP
    CP -.->|"built against"| C
    C -->|"a call, Use"| M
    M -->|"checks fit, then Invoke"| P
```

```mermaid
sequenceDiagram
    participant H as The holder's window
    participant G as Matter's page
    participant M as Main's gluon hub
    participant O as The owner's process
    H->>G: draw these references
    G->>M: watch them
    M->>O: describe, once per gluon
    O-->>M: title, status, needs you
    M-->>G: the description
    Note over G: the row, and the owner's<br/>component in the box
    O->>M: changed
    M->>O: describe again
```

## Rules

- **Contracts are build-time only; all calls route through main.** A consumer reaches a provider only via `@matter/<provider>` (`matter/contract`), pins one version per interface (`uses: [iface.v1]`), and records each used member's fingerprint at build (`contractsOf`). Windows must never bundle runtime values from another quark's contract (`windowContractRefusal`).
- **Every dependency is optional; cycles fail.** Consumers start alongside providers without waiting and keep running when a provider is missing, off, failed, or incompatible; only dependency cycles fail (`dependencyPlan`). Main binds a consumer only to a running provider whose exported fingerprints fit (added members fit; changed, removed, or missing versions do not—`binds` / `misfit`). Shutdown stops consumers before providers, skipping cycles.
- **Dynamic routing and caller preservation.** Consumers call via `Use` and follow state via `Follow` (`NativeRpcs`). Main routes each request to whoever currently runs the provider, carries the outer caller stamp unchanged, and re-binds automatically when a provider recovers.
- **Only main stamps gluon identity; holding grants nothing.** Quarks obtain a `GluonRef` (pinning the owner's ID, [installation](../glossary.md#installation), and title so reinstalls never alias recycled item IDs) via `Gluons.ref` (contract-checked plus one `describeNow`) or `Gluons.named` (allowed only while answering an agent call). Holders must use the owner's contract to read item data.
- **One hub watch per gluon; owners own `find` and `describe`.** Main's gluon hub deduplicates watches (capped at `GLUON_LIMITS.watches`, at most 8 concurrent describes per owner), re-describing on `Gluons.changed` or user retry; newer searches supersede older ones (`GLUON_SEARCH_SUPERSEDED`). Owners implement `Gluons.of(kind)` (`find` up to 50 items, `describe` returning status or `{ gone: true }` only for known absence, never load failures). Field limits are enforced in code points (`gluonFields`: 512 ID, 200 title/status/query).
- **Owner UI, visibility leases, and conversation placement.** Owners draw inside `ViewSlot` in their own scope (`place` is `preview` or `pane`; `framed` omits header chrome; previews must leave live surfaces untouched). A visible drawn gluon holds a visibility lease on its owner so paced checks run without an owner window open ([the page's state](shell.md#rules)). In conversations, held items render once per reply (`heldOnce`) and open in one shared side panel (`HeldBeside`, auto-following `newer` items). A held item is a chip whose press opens its peek (`GluonChip`, `GluonPeek`), and only the latest answer's and the newest ended task's items are open cards (`GluonCard`). A window that gives `AgentConversation` a `beside` takes every Beside there, and the conversation opens no panel of its own (`src/ui/gluons/beside.ts`). `GluonList` isolates Undo, picker, and drag state per `listKey`.

## How it fails

| Failure | What the person sees | What Matter does |
| --- | --- | --- |
| Provider missing or off | Nothing (person's choice) | Calls fail `DEPENDENCY_UNAVAILABLE`. |
| Provider failed to start or crashed | Consumer runs with optional-quark warning | Calls fail `DEPENDENCY_UNAVAILABLE` (with `detail.mayHaveRun` if in flight); re-binds when ready. |
| Provider version/fingerprint mismatch | Consumer runs with warning naming which side to update | `misfitRefusal` explains the mismatch; calls fail `DEPENDENCY_UNAVAILABLE`. |
| Dependency cycle | "It and Y need each other" | Both quarks fail. |
| Gluon owner off, failed, or describe error | Off: "Y is off" (**Turn on**); Failed: "Y is unavailable"; Describe error: saved title (**Try again**) | Re-describes when owner recovers or on retry. |
| Item gone or owner reinstalled | "No longer in Y" until **Remove** | Keeps reference (`GLUON_GONE` on `Gluons.ref`). |
| Unknown kind or superseded search | — | `GLUON_KIND_UNKNOWN`; `GLUON_SEARCH_SUPERSEDED` (picker retries once). |
| Owner gluon UI throws | Error inside its own box with **Try again** | Holder keeps working. |

## Where it lives

| Responsibility | Owning files |
| --- | --- |
| Build contracts, identity & window checks | `src/sdk/build/contract-identity.ts`, `src/sdk/build/declared-contracts.ts`, `src/sdk/build/contract-owners.ts`, `src/sdk/build/package-manifest.ts` |
| Dependency planning & runtime bindings | `src/quark-host/dependencies.ts`, `src/quark-host/bindings.ts`, `src/quark-host/quark-host.ts` |
| Gluon schemas, SDK, hub & message pointers | `src/sdk/gluons.ts`, `src/sdk/gluons-schema.ts`, `src/sdk/backend/services.ts`, `src/quark-host/gluon-hub.ts`, `src/quark-host/gluon-watch.ts`, `src/quark-host/cards.ts`, `src/agent/context-text.ts` |
| Gluon rendering & conversation side panel | `src/renderer/ViewSlot.tsx`, `src/renderer/gluon-host.tsx`, `src/ui/gluons/GluonCard.tsx`, `src/ui/gluons/GluonChip.tsx`, `src/ui/gluons/GluonPeek.tsx`, `src/ui/gluons/GluonLarge.tsx`, `src/ui/gluons/GluonList.tsx`, `src/ui/conversation/HeldBeside.tsx`, `src/ui/conversation/held-once.ts` |
