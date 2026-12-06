// What one computer's Matter asks of another's for its agents: one call of
// one tool, and the follow of the helpers it started there. X is the
// computer whose agent asks, Y the one that runs the work. X's server asks
// Y's door with the session `computers.json` keeps, as a paired device does
// (`docs/architecture/agent-subagents.md`, Helpers on another computer).
//
// Both are `POST`, with a JSON body, from a paired session only, and answer:
// - 200 with the answer's JSON;
// - 400 when the body isn't one this release reads (a bug of the asker's);
// - 404 with Matter's own word, `NOT_PAIRED_HEADER`, when the session isn't
//   paired, or was unpaired while the call ran: X reads it as
//   `COMPUTER_UNPAIRED`, and a 404 without it as no word of Y's;
// - 409 when the asker runs another build (`build`): X reads it as
//   `COMPUTER_OUTDATED`, and nothing crosses between the two;
// - 503 while Y restarts into an update, as `GET /computer` does.

import { QUARK_LIMITS } from "../sdk/limits.ts";
import { MATTER_TOOLS } from "../sdk/matter-names.ts";

export type {
  Bound,
  ComputerHelpersAnswer,
  ComputerHelpersAsked,
  ComputerToolAnswer,
  ComputerToolAsked,
  FollowedHelper,
  HelperOrigin,
  HelperStanding,
  HelperTold,
} from "./computer-agents-schema.ts";

/** Where a computer asks one call of one of `COMPUTER_TOOLS` here
 * (`ComputerToolAsked`, answered `ComputerToolAnswer`). */
export const COMPUTER_TOOL_PATH = "/computer/tool";

/** Where a computer follows the helpers it started here
 * (`ComputerHelpersAsked`, answered `ComputerHelpersAnswer`). */
export const COMPUTER_HELPERS_PATH = "/computer/helpers";

/** The tools another computer's agents call here with their own input
 * alone: `matter_engines` says what can run here; the quark tools list this
 * computer's quarks, read their operations, call one and install one (each
 * install on this computer's card); `matter_screenshot` captures this
 * computer's Matter windows under its allowed action; `matter_appearance`
 * reads and changes this computer's look under its own; and
 * `matter_task_cancel` cancels a task one of those calls became. */
export const PLAIN_TOOLS = [
  MATTER_TOOLS.engines,
  MATTER_TOOLS.quarks,
  MATTER_TOOLS.quarkOperations,
  MATTER_TOOLS.quarkCall,
  MATTER_TOOLS.quarkInstall,
  MATTER_TOOLS.quarkInstallFolder,
  MATTER_TOOLS.screenshot,
  MATTER_TOOLS.appearance,
  MATTER_TOOLS.taskCancel,
] as const;

/** The helper tools that act in a tree X started, named by `helper`, beside
 * its message (`matter_subagent_send`), which carries a bound. Its waits are
 * X's own, fed by the follow: X asks none here. */
export const TREE_TOOLS = [
  MATTER_TOOLS.subagentStop,
  MATTER_TOOLS.subagentRead,
  MATTER_TOOLS.subagentAnswer,
] as const;

/**
 * The tools another computer's agents may call here, through
 * `COMPUTER_TOOL_PATH`, and nothing else: the one list both the route's
 * dispatch and what X offers its agents for another computer read. The
 * plain ones; `matter_task`, held up to `waitMs` while the task waits
 * (`ComputerToolAsked`); and the helper tools, which start, message, stop,
 * read and answer helpers in a tree X started. A task is the
 * asking computer's own: one its calls here became, never another's. @public
 */
export const COMPUTER_TOOLS = [
  ...PLAIN_TOOLS,
  MATTER_TOOLS.task,
  MATTER_TOOLS.subagentStart,
  MATTER_TOOLS.subagentSend,
  ...TREE_TOOLS,
] as const;
/** X's half's. @public */
export type ComputerTool = (typeof COMPUTER_TOOLS)[number];

/** The most either request's body may be, read before it is parsed: a
 * start's prompt and its origin fit many times over. */
export const COMPUTER_ASKED_MAX_BYTES = 1_048_576;

/** The longest a follow, or a read of a task, is held open without a
 * change before it answers none: under the tailnet's own proxy limit, to be
 * measured against Tailscale Serve once. */
export const FOLLOW_WAIT_MAX_MS = 50_000;

/** The most helpers one follow names: one computer's agents' open helpers
 * here, many times over. */
export const FOLLOWED_MAX = 256;

/** The most of what was told one answer carries for one helper, oldest
 * first: the rest come in the next answer, after the last one X took. */
export const TOLD_MAX = 64;

/** Where a helper stands when Y has no such helper: never started there,
 * or no longer kept. X echoes it as `seen`, so Y says it once. */
export const HELPER_GONE = "gone";

/** The most an answer's message words carry, each, past any answer told
 * whole (`answerText`): longer words, as a failure's, are cut, said so. */
export const MESSAGE_MAX = 65_536;

/** Image MIME types a tool answer from another computer carries (`matter_screenshot`
 * PNGs and quark tool images). */
export const COMPUTER_IMAGE_MIMES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;

/** The most image data (total base64 bytes across all image parts) one tool
 * answer from another computer carries: matches `QUARK_LIMITS.resultBytes`
 * (4 MiB). Above it, the route answers a coded `RESULT_TOO_LARGE` failure
 * rather than dropping the image. */
export const COMPUTER_IMAGE_MAX_BYTES = QUARK_LIMITS.resultBytes;

/** The most bytes an answer from `POST /computer/tool` or `POST /computer/helpers`
 * may carry on the wire: the image bound plus room for text parts and JSON framing. */
export const COMPUTER_ANSWER_MAX_BYTES = COMPUTER_IMAGE_MAX_BYTES + 16 * MESSAGE_MAX + 65_536;
