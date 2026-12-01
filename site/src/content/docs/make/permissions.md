---
title: Allowed actions and confirmations
summary: Put what acts as the person behind an allowed action, ask the person first, and act on exactly what they approved.
---

![quark.json declares an action, which starts off; the person turns it on; Matter refuses a call while it is off, and checks it again at the yes before the handler acts](figure:permission-life)

## Declare the action

Work that acts as the person beyond the quark's own data, such as sending or deploying, needs an **allowed action**. Matter checks only that the person turned it on, so an action can also guard the quark's own data, such as removing an item. The `tools` example's `quark.json`:

```json
"permissions": [
  {
    "id": "send",
    "title": "Send messages"
  }
]
```

## Write the tool

From the `tools` example's `src/service.ts`: the failure it may answer, and the method that needs the action.

```ts
export class AlreadySent extends CodedError<AlreadySent>()("ALREADY_SENT", {
  fields: { to: Schema.String },
  message: ({ to }) => `This was sent to ${to}.`,
  agentGuidance: "Don't send it again; send something else if the person asks.",
}) {}
```

```ts
send: {
  input: Message.fields,
  output: Sent,
  errors: [AlreadySent],
  // Matter refuses it while off, before and around the confirmation.
  permission: "send",
  tool: {
    title: "Send a message",
    description: "Sends `text` to `to` once the person approves it; answers `{to, text, at}`.",
    outside: true,
    // Every send waits for the person's yes (Person.confirm): the mode asks nothing more.
    asks: true,
    card: views.sent,
  },
},
```

While the action is off, Matter refuses the method with `PERMISSION_OFF` before your code runs, for the window, background work, and calls made within another call. On an agent's first direct call before the person has decided, Matter shows its own card (**Turn on “…” for …?**) before any of your code runs: **Turn on and do this** turns the action on and runs that call (for a tool with `asks: true` it reads **Turn on**, and the tool's own confirmation follows), while **Keep off** keeps it off and refuses future calls with `PERMISSION_OFF`. Agents reach only methods with `tool`. To offer the same work in the window without the action, give the window a second method with neither `permission` nor `tool`. `matter-quark link` writes the key's type for the editor.

## Ask the person, then act

Its handler in `src/index.ts`, guarded by `const lane = yield* Semaphore.make(1);` so the same message can't pass the check twice:

```ts
send: Effect.fn(function* (message) {
  const { sent } = yield* outbox.get;
  if (sent.some((s) => s.to === message.to && s.text === message.text))
    return yield* new AlreadySent({ to: message.to });
  yield* Person.confirm({
    title: `Send to ${message.to}?`,
    rows: [{ label: "Message", value: message.text }],
    confirmLabel: "Send",
  });
  // What the person approved is what goes: nothing is looked up again.
  yield* deliver(message);
  const done = { ...message, at: DateTime.formatIso(yield* DateTime.now) };
  yield* outbox.change((draft) => {
    draft.sent.unshift(done);
  });
  return done;
}, lane.withPermit),
```

- Check the target before asking, and fail with your code when it's gone or already done.
- The lane holds through the confirmation card and the save, so a second send of the same message waits for this one. It fails `ALREADY_SENT` once the first was sent and recorded, and asks again if the first was declined or failed.
- It goes on at the person's yes. An agent's call answers the agent with a [task](/docs/connect/what-agents-get#when-a-call-waits-for-you) while the confirmation card waits.
- Send exactly what the card showed. Never look the target up again after the yes. If it changed, fail.
- Matter checks the allowed action before the card and again at the yes, for this call and each call it was made within.
- `Person.ask` takes a typed answer, such as a one-time code. `Person.pick` offers two ways to say yes.

The `tools` example shows the whole outbox. Its `deliver`, in `src/outbox.ts`, sends nothing: put your delivery there.

## What the card shows

| Field | Shows |
| --- | --- |
| `title` | The question, up to 300 code points |
| `rows` | `{ label, value, warn? }`: the facts the person decides on. `warn` draws the eye. |
| `summary` | One sentence naming the consequence, where the title and rows don't |
| `confirmLabel` | The yes button's words, the action, such as **Send** |
| `declineLabel` | The no button's words, such as **Deny** in place of **Decline** |
| `danger: true` | The action as destructive |
| `deliberate: true` | Declining first, and Enter never says yes |
| `typeToConfirm` | Words the person types before the button enables |
| `details` | `{ label, items }`: reading under the rows, such as release notes |

A card past its limits is never shown, and the call fails `ACTION_UNCONFIRMED`. Every limit: [Allowed actions and confirmations](/docs/quark-contract#allowed-actions-and-confirmations).

## Test it

From the `tools` example's `test/tools.test.ts`:

```ts
const quark = yield* runQuark({
  folder: join(import.meta.dirname, ".."),
  permissions: { send: true },
  answer: (ask) => (ask.rows?.[0]?.value === "Hello" ? "confirmed" : "cancelled"),
});
const message = { to: "team", text: "Hello" };
expect(yield* quark.agent.call(Outbox.send, message)).toMatchObject(message);
expect(yield* Effect.flip(quark.agent.call(Outbox.send, message))).toMatchObject({
  code: "ALREADY_SENT",
});
expect(
  yield* Effect.flip(quark.agent.call(Outbox.send, { to: "friend", text: "Bye" })),
).toMatchObject({ code: "DECLINED" });
```

`permissions` turns actions on as the quark starts. `answer` gets each confirmation and answers `"confirmed"` or `"cancelled"`. More: [Stand in for the person](/docs/make/testing#stand-in-for-the-person).

## When the person says no

| `Person.confirm` fails with | When |
| --- | --- |
| `DECLINED` | The person said no |
| `ACTION_UNCONFIRMED` | The confirmation card closed unanswered |
| `CONFIRMATION_BUSY` | Too many requests wait |
| `PERMISSION_OFF` | The action went off |

Where a no is an expected branch, handle it with `Effect.catchTag("DECLINED", …)`.

## When no call is there

`Person.confirm` compiles only in a handler. In `start`, a poll check or forked work, the type check fails with the type `OnlyInACall`.

- `Quark.confirm({ title, rows?, confirmLabel, permission? })` asks as the quark, outside a call.
- Work that acts later checks `yield* Quark.allowed("send")` just before it acts.

The exact rules: [Confirmations](/docs/quark-contract#confirmations-quark-agents-and-notifications).
