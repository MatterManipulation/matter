// What a quark may import: each component lives in a module of its own, which
// imports the others from there, never from here. Matter's page's own parts
// are `@matter/ui/host` (`host.tsx`), the same one copy, which the kit's
// version doesn't follow.

export { AgentIcon } from "./AgentIcon.tsx";
export {
  ActionMenu,
  type ActionMenuState,
  type MenuAction,
  type MenuChoice,
  type MenuEntry,
  type MenuGroups,
  type MenuSubmenu,
  useActionMenu,
} from "./action-menu.tsx";
// A card that waits for the person's answer says so: an opened page gives way.
export { useAsking } from "./asking.ts";
// A computer's icon, named by its tooltip, where a row doesn't write its name.
export { ComputerMark } from "./ComputerMark.tsx";
export { ConfirmModal } from "./ConfirmModal.tsx";
export { type CommandKeys, useCommandKeys } from "./command-keys.ts";
export {
  AgentConversation,
  type AgentConversationProps,
} from "./conversation/AgentConversation.tsx";
export {
  type AgentConversationRead,
  useAgentConversation,
} from "./conversation/agent-conversation-read.ts";
// Copy, whose face turns to a tick once copied: Matter's own, a quark's too.
export { CopyButton } from "./conversation/CopyButton.tsx";
export { CommandBlock } from "./conversation/markdown/CodeBlock.tsx";
export type { FilePlace } from "./conversation/markdown/file-paths.ts";
// Work under way, the conversation's own sign, wherever a quark shows it.
export { Working } from "./conversation/marks.tsx";
export {
  NewConversation,
  type NewConversationHandle,
  type NewConversationProps,
  type NewConversationSent,
} from "./conversation/NewConversation.tsx";
// Whether the pointer is a finger (`pointer: coarse`), as Matter's own parts read it.
export { useFinger } from "./conversation/use-finger.ts";
export { WindowDock } from "./dock.tsx";
export { useEscapeToClose } from "./escape-stack.ts";
export { useFullPage } from "./full-page.ts";
export type { Beside } from "./gluons/beside.ts";
export { GluonBox, type GluonBoxProps } from "./gluons/GluonBox.tsx";
export { GluonList, type GluonListProps } from "./gluons/GluonList.tsx";
export { HandRow } from "./hand-row.tsx";
export { Icon, IconFrame, type IconName } from "./icons.tsx";
export { ModalBackdrop, ModalPanel } from "./Modal.tsx";
export { MenuField, type MenuOption, usePopoverMenu } from "./menu.tsx";
export * as pixelArt from "./pixel-art.ts";
export { usePopover } from "./popover.ts";
export {
  Button,
  FieldRow,
  ListState,
  Pill,
  ProblemNotice,
  RangeField,
  SearchField,
  Segmented,
  StatusDot,
  Switch,
  TextAreaField,
  TextField,
} from "./primitives.tsx";
export { RunOn } from "./RunOn.tsx";
export { relativeTime, useNow } from "./relative-time.ts";
export { type NamingRan, type RenameEntry, RenameField, useRename } from "./rename.tsx";
export { SettingRow, SettingsAdvanced, SettingsCard, SettingsGroup } from "./settings.tsx";
export { type Sidebar, SidebarLayout, useSidebar } from "./sidebar.tsx";
export { Tooltip, type TooltipSide } from "./Tooltip.tsx";
export { useCompact, useInHand } from "./use-compact.ts";
export {
  useWindowInSight,
  type WindowActionList,
  WindowActions,
  type WindowLead,
} from "./window-actions.tsx";
export { useWindowKeys } from "./window-keys.ts";
// A place in a quark's window, as a gluon's `open` takes one.
export type { WindowLocation } from "./window-location.ts";
