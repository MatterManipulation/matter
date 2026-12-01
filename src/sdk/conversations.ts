import type {
  ConversationAddress,
  ConversationTarget,
  HelperTree,
} from "./conversations-schema.ts";

export type {
  ComputerTree,
  ConversationAddress,
  ConversationTarget,
  HelperConversation,
  HelperTree,
  OwnConversation,
  ParentConversation,
  QuarkConversation,
  QuarkConversationTarget,
  SideConversation,
} from "./conversations-schema.ts";

/** A conversation by which one it is, whichever life: what holds something for
 * it (a draft, a store) goes by this. */
export function targetKey(target: ConversationTarget | ConversationAddress): string {
  switch (target.kind) {
    case "matter":
      return "matter";
    case "side":
      return `side:${target.side}`;
    case "quark":
      return JSON.stringify([target.installation, target.key]);
    case "helper":
      // Its parent's life too: a helper of an earlier one is another's.
      return JSON.stringify([
        "helper",
        target.parent.kind === "quark"
          ? [target.parent.installation, target.parent.key, target.parent.record]
          : target.parent.kind === "computer"
            ? ["computer", target.parent.device, target.parent.tree]
            : "matter",
        target.helper,
      ]);
  }
}

/** Whether two addresses name the same conversation. */
export function sameConversation(a: ConversationAddress, b: ConversationAddress): boolean {
  switch (a.kind) {
    case "matter":
      return b.kind === "matter";
    case "side":
      return b.kind === "side" && a.side === b.side;
    case "quark":
      return (
        b.kind === "quark" &&
        a.installation === b.installation &&
        a.key === b.key &&
        a.record === b.record
      );
    case "helper":
      return b.kind === "helper" && a.helper === b.helper && sameTree(a.parent, b.parent);
  }
}

/** Whether two helpers' trees are the same: one conversation's here, or one
 * tree another computer started. */
export function sameTree(a: HelperTree, b: HelperTree): boolean {
  if (a.kind === "computer" || b.kind === "computer")
    return (
      a.kind === "computer" && b.kind === "computer" && a.device === b.device && a.tree === b.tree
    );
  return sameConversation(a, b);
}
