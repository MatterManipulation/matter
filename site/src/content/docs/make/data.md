---
title: Data and secrets
summary: Save data and keep secrets.
---

![The handler changes the list, the file in the data folder is written, and Matter sends what changed to every window, which redraws](figure:state-path)

## Keep state

From the starter's `src/index.ts`:

```ts
const list = yield* State.stored(List.state, { file: "list.json", initial: { items: [] } });
```

```ts
yield* list.change((draft) => {
  draft.items.unshift(item);
});
```

| `list.` | Does |
| --- | --- |
| `get` | Reads it |
| `set(value)` | Replaces it |
| `change(draft => …)` | Changes it in place. Only what changed travels to windows. |
| `changes` | A Stream of its value now, then each new one |

- A write succeeds once the file has it. One the schema refuses is a bug in the quark: check what a person typed in the method's `input`.
- A state can be a number, a string or null too. Those are replaced with `set`; `change` is for an object or a list.
- A missing file starts as `initial`. One that doesn't decode fails `start` with `STATE_UNREADABLE`, and stays untouched.
- `State.memory(List.state, initial)` keeps it for the run only, with no file.
- Give the state to `implement(List, { state: list, … })`, and windows read it with `useLive(List.state)`.

## Change what it keeps

A stored file is its version and its value, `{ "version": 1, "data": … }`. When the shape changes, raise `version` and give `migrate`, which turns a file's data from an older version into this one's. From the `stored` example:

```ts
const notes = yield* State.stored(Notes.state, {
  file: "notes.json",
  initial: { notes: [] },
  version: 3,
  migrate: (data, from) =>
    toVersion3(
      from === 1 ? toVersion2(data) : Schema.decodeUnknownSync(Version2)(data, STRICT),
    ),
});
```

`toVersion2` and `toVersion3` each take a file's data one version up, and every older shape is decoded with `onExcessProperty: "error"`, so a key it didn't have stops the migration instead of vanishing.

| The file | What happens as the quark starts |
| --- | --- |
| None | `initial`, saved at `version` |
| The same version | Its data, checked by the schema |
| An older version | Copied to `notes.json.v<n>.bak`, migrated, checked, then saved. An earlier copy holding other bytes stays, and this one is `notes.json.v<n>.2.bak` |
| A newer version | `STATE_UNREADABLE`, the file untouched; the person is told to update the quark |
| No version, or not UTF-8 | `STATE_UNREADABLE`, the file untouched |

A copy, migration, check or final save that fails stops the quark with `STATE_MIGRATION_FAILED`. The file stays as it was, and the person is told where the copy is. A quark several versions on steps through each in `migrate`.

## Use SQLite

A list of tens or hundreds of items is a stored value. Past thousands of records, or for queries, use SQLite: install `better-sqlite3`, and open it in `start` with `Effect.acquireRelease`, closing it in the release. The build carries native packages like it with the quark.

Keep the database's version in `PRAGMA user_version`, read first through a read-only connection: one that can write checkpoints and removes the WAL file even when it only reads. An empty database at version 0 is new; refuse a newer one, a negative one or one you don't recognise untouched. Before stepping an older one, copy it whole with `VACUUM INTO` to a name no other copy has, then run each step and its new `user_version` in one transaction.

## Keep secrets

Declare each key in `quark.json`. From the `settings` example:

```json
"secrets": [
  {
    "key": "key",
    "title": "Service key",
    "description": "The key the service gave you, from its dashboard."
  }
]
```

| Use | For |
| --- | --- |
| `yield* Secrets.get("key")` | An Option of the value, Redacted |
| `Secrets.set`, `Secrets.remove` | Change one |
| `(yield* Secrets).changes` | A Stream of each key as it changes |
| `Setting.secret` | A row in its [settings](/docs/make/ui#add-settings) where the person enters it |
| `matter_secret_request` | An agent asks the person for it. The value goes straight to the store. |

A family of keys declares `prefix` in place of `key`. Matter refuses a key `quark.json` doesn't declare. Keep secrets out of state, logs and tool answers, and give a credential file you write mode `0o600`.

## Write a file another program edits

Show the change in `Person.confirm`'s `diffs`, `{ path, before, after }`. Before writing, check the file still holds `before`, and fail with a code if it changed. Then write exactly `after`.

## Where data lives

`(yield* Quark).dataDir` is the quark's data folder. Updates and reinstalls keep it. Removal keeps it unless the person deletes it, and clears the quark's secrets and allowed actions. See [Your data](/docs/use/data).
