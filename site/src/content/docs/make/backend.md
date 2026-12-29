---
title: Backend and tools
summary: Write backend services and agent tools.
---

![A window's button calls a method through Matter, which checks its allowed action, and the handler's answer comes back to the window](figure:call-path)

## Declare a service

`src/service.ts` names what the backend offers to the window, agents and tests. From the starter's `src/service.ts`:

```ts
export const List = defineService("list", {
  state: Schema.Struct({ items: Schema.Array(Item) }),
  items: {
    output: Schema.Array(Item),
    tool: {
      title: "Read the list",
      description: "Every item, newest first, as `[{id, title, done, at}]`.",
      read: true,
    },
  },
  add: {
    input: { title: Title },
    output: Item,
    tool: {
      title: "Add an item",
      description: "Adds `title` to the top of the list, and answers with the item.",
    },
  },
  setDone: {
    input: { ids: Ids, done: Schema.Boolean },
    errors: [ItemGone],
    tool: {
      title: "Mark items done or not done",
      description: "Sets `done` on each item in `ids` in one change; fails if any is gone.",
    },
  },
  remove: {
    input: { ids: Ids },
    errors: [ItemGone],
    tool: {
      title: "Remove items",
      description: "Removes each item in `ids` from the list for good; fails if any is gone.",
      destructive: true,
      describes: true,
    },
  },
});
```

A member's name is camelCase, at most 64 characters, and none of `key`, `of`, `context`, `use`, `useSync`, `pipe`, `asEffect`, `name`, `length`, `prototype`, `caller`, `arguments`, `call`, `apply`, `bind`, `toJSON`, `Service`, `stack`, `availability`, `constructor`, `toString` or `valueOf`.

A schema member is live state, which windows draw. An object member is a method:

| Field | Holds |
| --- | --- |
| `input` | Its fields, checked before your handler runs |
| `output` | What it answers, if anything |
| `errors` | The failures it may answer ([below](#fail-with-a-code)) |
| `permission` | The allowed action it needs ([Allowed actions and confirmations](/docs/make/permissions)) |
| `tool` | Makes it a tool for agents too ([below](#make-it-a-tool)) |
| `timeout` | How long a call may take, up to an hour. 30 s otherwise (`QUARK_LIMITS.callMs`). |

## Implement it

`src/index.ts` in every quark [`matter-quark new`](/docs/make/first-quark#2-make-the-quark) makes implements `List` with `defineQuark({ services: [List], start })`: it opens `State.stored`, publishes items to `Palette`, and returns `implement(List, …)`.

`start` runs once per run and returns an implementation of each listed service. It shares 10 s (`QUARK_LIMITS.activationMs`) with reading settings and building `provide`. What it acquires ends with the run.

- Do no work at import. The build loads the module to read what it declares.
- Import Effect by module, such as `effect/Schema`. The build refuses `effect` itself.
- Use a semaphore (`Semaphore.make(1)` and `lane.withPermit`, as the starter's `setDone` and `remove` do) to run one check-and-change at a time.
- A service of your own, such as an upstream's client, goes in `provide`, where a [test](/docs/make/testing#choose-a-runner) can replace it.

## Make it a tool

`tool: { title, description }` makes the same handler a tool, named `matter_<id>_<method>`: the ID as written, the method in snake case. In `reading-list`, the starter's `add` is `matter_reading-list_add`, and a method `waitFor` would be `matter_reading-list_wait_for`. The description says what it does, when to use it and what it answers. Mark its kind with `true`:

| Mark | Says the tool |
| --- | --- |
| `read` | Only reads. Without it, the tool is a write. |
| `outside` | Reaches outside Matter, such as a message sent |
| `destructive` | Deletes or overwrites what can't be had back |

The agent reads a string as itself, no answer as `Done.` and the rest as JSON, up to 64 KB (`QUARK_LIMITS.agentResultBytes`). A call answers with a [task](/docs/connect/what-agents-get#when-a-call-waits-for-you) once it asks the person, or after 30 s if its `timeout` is longer. A default call ends at 30 s with `QUARK_TIMEOUT`, not counting time it waits for the person.

## Fail with a code

From the starter's `src/service.ts`:

```ts
export class ItemGone extends CodedError<ItemGone>()("ITEM_GONE", {
  message: "Nothing changed: an item is no longer in the list.",
}) {}
```

- List it in the method's `errors`. The handler fails with `return yield* new ItemGone()`, as `setDone` does.
- A failure can also carry `fields`, `guidance` for the person and agents, and `agentGuidance` for agents alone ([`AlreadySent`](/docs/make/permissions#write-the-tool)).
- Its `message` is a string, or a function of its `fields`.
- Matter's own failures, such as `PERMISSION_OFF` and `DECLINED`, need no entry.
- A throw or `Effect.die` is a bug. The **Log** tab keeps its cause.

## Use Matter's parts

The backend uses these from `@matter/sdk/backend`:

| Service | Does |
| --- | --- |
| `Call` | In a handler, who called (`caller`) and the agent behind it (`agent`) |
| `State` | Live state, kept in a file or for the run ([Data and secrets](/docs/make/data)) |
| `Person` | Asks the person ([Allowed actions and confirmations](/docs/make/permissions)), or notifies them with `notify({ title, body?, key? })` |
| `Quark` | Its `id` and `dataDir`, `background` for work that outlives a call, and `allowed` |
| `Poller` | Checks an upstream on a pace ([below](#check-on-a-pace)) |
| `Processes` | Runs a program with `command`, or in a terminal with `pty`, until its scope ends |
| `Windows` | Opens one of its [views](/docs/make/ui#give-the-window-several-places), in a call |
| `Secrets`, `Settings` | [Keys](/docs/make/data#keep-secrets) Matter keeps, and [settings](/docs/make/ui#add-settings) the person changes |
| `Agents` | Agents of its own, and messages to Matter's agent ([below](#run-agents-of-its-own)) |
| `Generate` | One answer of a given shape from the person's fast model |
| `Gluons` | Items other quarks hold ([Gluons](/docs/make/other-quarks#offer-items-as-gluons)) |
| `Palette` | Its items in Matter's search (the `palette` example) |
| `Setup` | What the person must set up before it works |
| `Web` | [Web pages](/docs/make/web) in its window |

## Check on a pace

Use an upstream's push signal or blocking read where it has one. Otherwise, from the `watch` example's `src/index.ts`:

```ts
const checkNow = yield* Poller.every("1 minute", check, {
  tell: (now, before) =>
    before && Exit.isSuccess(now) !== Exit.isSuccess(before)
      ? Person.notify({
          title: Exit.isSuccess(now) ? "The site is back" : "The site is down",
          key: "site",
        })
      : Effect.void,
});
```

The gap is 10 s or more, longer after a failure, and two checks never overlap. Without `tell` or `unseen: true`, checks pause while nothing of the quark is on screen. Use `unseen: true` only to keep shared work current, such as a clone agents read; check less often when it stays unchanged. Never run a timer of your own.

## Run agents of its own

`yield* Agents.open({ key, name, folder, instructions? })` gives a conversation's handle, and `tell(text)` sends it work. Draw it with `AgentConversation` from `@matter/ui`, as the `agents` example does. Its live `AgentState.folder`, when present, gives the working folder for relative approval targets; **Details** keeps full paths.

`Agents.tell("matter", text)` tells Matter's agent, and `Agents.tell(agent, text)` the agent behind a call, unless it is outside Matter.

## Show a card in the conversation

From the `tools` example's `ui/views.ts`:

```ts
export const views = defineViews({
  sent: {
    title: "Sent message",
    card: {
      input: Message,
      result: Sent,
    },
  },
});
```

A tool's card draws the call's answer in a conversation. The method's tool names it, `card: views.sent`, and `defineUi`'s `components` draws it with the call's `input` and `result`. Running cards and cards in other clients: [Cards](/docs/quark-contract#cards).
