# Kit changes

What a quark must change for a version of Matter's dev kit, newest first. Each `## Kit` heading is a kit version, the UTC date and hour it was made; its `### Breaking` entries say what a quark changes, and a version without them needs nothing. What the kit has is in `matter_quark_guide` and `docs/quark-contract.md`. `## Unreleased` stays empty. A quark's `kit` in quark.json names the version it was last made for: to bring it up to date, make the changes of the sections newer than it, then set `kit` to the newest.

Until Matter's first release this file holds one section, the kit as it is: Matter was rebuilt on Effect, and nothing earlier is supported. A quark written for an earlier kit is brought up to date from the guide, not from notes. Changes are recorded here from the first release on.

## Unreleased

## Kit 2026.12.05.17

The kit as Matter's first release has it. Nothing to change from: a quark is written for this kit from the guide. Since 2026.12.04.15:

- `IconName` has `redo`, Undo's pair (Lucide's `redo-2`): a quark's Redo draws it rather than an arrow or Reload.
- The call fields of Matter's card turning an allowed action on (`PermissionCard`) carry `path`, for a value keyed `path`, which the card shows first and whole.
