import { join } from "node:path";
import * as Schema from "effect/Schema";
import type { ComputerTree } from "../sdk/conversations.ts";
import { computerTreeSchema } from "../sdk/conversations-schema.ts";
import { STRICT } from "./file.ts";

/**
 * Where the trees of helpers other computers' agents started here are kept:
 * `<home>/linked/<device>/<tree>/`, a tree's record (`tree.json`) and its
 * helpers in `helpers/`, its root among them under the tree's own ID. A
 * device's folder holds everything its computer started: Unpair closes it.
 */
export const LINKED_FOLDER = "linked";

/** Where a device's trees are. */
export const deviceFolder = (home: string, device: string) =>
  join(
    home,
    LINKED_FOLDER,
    Schema.decodeUnknownSync(computerTreeSchema.fields.device)(device, STRICT),
  );

/** The folder a tree keeps its record and its helpers in. */
export const treeFolder = (home: string, tree: ComputerTree) =>
  join(
    deviceFolder(home, tree.device),
    Schema.decodeUnknownSync(computerTreeSchema.fields.tree)(tree.tree, STRICT),
  );
