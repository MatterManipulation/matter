// Matter's page's own parts, beside everything a quark may import: Matter's
// window draws with the one copy every quark window shares, so its request
// cards, switches, hosts and stores meet the same frame, context and state as
// a quark's conversation and gluon lists do. Unversioned: the kit's version
// doesn't follow it, and a quark's tests that import it (to give a view the
// contexts Matter's window gives it) may need changes at any kit.

export { ComputerGlyph } from "./ComputerMark.tsx";
export { type ComputerLog, ComputerLogContext } from "./computer-log.ts";
export { ConversationAt } from "./conversation/AgentConversation.tsx";
export { ApprovalPending, ApprovalTitle, useApprovalFacts } from "./conversation/ApprovalCard.tsx";
export {
  allowLabel,
  noEnter,
  useApprovalAnswer,
  useArmed,
} from "./conversation/ApprovalOptions.tsx";
export { askInFront } from "./conversation/ask-in-front.ts";
export { asksTo, optionRoles } from "./conversation/asked-what.ts";
export { ComputerAwayContext, useComputerAway } from "./conversation/away.ts";
export {
  ConfirmationForm,
  freshPressOnly,
  PermissionFacts,
  type RequestAnswered,
  RequestFacts,
} from "./conversation/ConfirmationForm.tsx";
export { forgetConversationsOf, useConversation } from "./conversation/conversation-store.ts";
export { Diff, keyed } from "./conversation/Diff.tsx";
export { findOwner, runFind } from "./conversation/find-owner.ts";
export { draftFits, handIntoDraft } from "./conversation/handoff.ts";
export {
  type ConversationHost,
  ConversationHostContext,
  type EngineRead,
  type KeptConversations,
  type KeptJournal,
} from "./conversation/host.ts";
export {
  AwayConversationView,
  KeptConversationView,
  type KeptPreferences,
} from "./conversation/KeptConversationView.tsx";
export { KeptPerComputer } from "./conversation/kept-per-computer.tsx";
export { type SentAnswer, sendAnswer } from "./conversation/lost-answers.ts";
export { HighlightedCode } from "./conversation/markdown/CodeBlock.tsx";
export { LargeView } from "./conversation/markdown/LargeView.tsx";
export { DocumentImage } from "./conversation/markdown/MarkdownImage.tsx";
export { OpenPath } from "./conversation/markdown/MarkdownText.tsx";
export {
  intoDraft,
  type WaitingMail,
  waitingBack,
  waitingOn,
} from "./conversation/outbox.ts";
export { conversationPlace } from "./conversation/place.ts";
// The one sheet, for what Matter's own page opens outside a window's view.
export { Typed } from "./conversation/QuestionFields.tsx";
export { QuestionForm, type QuestionReply, ROW } from "./conversation/QuestionForm.tsx";
export { ownOf, useQuestionAnswer } from "./conversation/question-answer.ts";
export { questionCardTitle } from "./conversation/question-card-title.ts";
export { declineOf, useRequestAnswer } from "./conversation/request-answer.ts";
export {
  Choice as ConversationChoice,
  ChoiceFeedback,
  useChoice,
} from "./conversation/Switches.tsx";
export { useScheduleBook } from "./conversation/schedules.ts";
export { sendFromAfar } from "./conversation/send-from-afar.ts";
export { ConversationMarkdown, ConversationTranscript } from "./conversation/Transcript.tsx";
export { formatCompactTarget, parseCompactTarget } from "./conversation/Usage.tsx";
export { DockSide } from "./dock-foot.tsx";
export {
  type Dismissed,
  dismissTop,
  onLayers,
  peekTop,
  topWithin,
  useEscapeLayer,
} from "./escape-core.ts";
export {
  type LeadRow,
  type PageHeads,
  type PageName,
  type ShownAsk,
  type WindowActs,
  type WindowFrame,
  WindowFrameContext,
} from "./frame.tsx";
export { GluonHostContext, type GluonShowing } from "./gluons/host.ts";
export {
  byFinger,
  type Hand,
  HandContext,
  NO_HAND,
  type Shared,
  type Touch,
  useHand,
} from "./hand.ts";
export {
  type Asker,
  AskerRing,
  Circle,
  doing,
  fitsFoot,
  further,
  HandCardFoot,
  HandCardMeans,
  HandCardNote,
  HandCardRow,
  HandCardThing,
  type Wants,
} from "./hand-card.tsx";
export { holdFrom } from "./hold.ts";
export * from "./index.tsx";
export { KEYBOARD_LEAST, keyboardGoes, onKeyboardGone } from "./keyboard-gone.ts";
export {
  type Places,
  PlacesContext,
  type WindowRoute,
  WindowRouteContext,
} from "./location.tsx";
export { idOf, isInert, MenuLevel, type MenuRow, offOf, signOf } from "./menu-level.tsx";
export type { PageGrip } from "./page-motion.ts";
export { within } from "./popover.ts";
// A window's port and the failure it answers: the host's wire, which a
// quark's test reaches only through `testWindowPort`.
export type { QuarkWindowPort, WindowFailure } from "./port.ts";
export { quarkHue } from "./quark-hue.ts";
export { type ScheduleEditing, ScheduleEditor } from "./ScheduleEditor.tsx";
export { SCHEDULE_GROUPS, ScheduleRow, scheduleGroup } from "./ScheduleRow.tsx";
export {
  type QuarkOwner,
  type QuarkPeer,
  type QuarkPeers,
  QuarkPeersContext,
  type QuarkRuns,
  QuarkRunsContext,
  QuarkScopeContext,
  QuarkWindowContext,
  type RunNow,
} from "./scope.tsx";
export { SegmentedControl } from "./segmented.tsx";
export { Sheet, useSheetMotion, useSheets } from "./sheet.tsx";
export { SECOND_TAP_MS } from "./sheet-motion.ts";
export { pageInHand } from "./use-compact.ts";
export {
  LoopbackContext,
  type LoopbackHost,
  WebPagesContext,
  type WebPagesHost,
  type WebPlace,
  type WebPlaceOptions,
  type WebPlaceState,
} from "./web-pages.ts";
export { windowList } from "./window-list.ts";
