import type { ConversationHost } from "@matter/ui/host";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { AgentBridge } from "../agent/bridge.ts";
import { appDocumentUrl } from "../contract/app-frames.ts";
import { FRAMED_WORD } from "../contract/framed-page.ts";
import type { PageLook } from "../contract/page-document.ts";
import { failureError } from "../sdk/errors.ts";

type Pages = NonNullable<ConversationHost["pages"]>;

/** What a framed page may say (`FRAMED_SCRIPT`). The page's own scripts can
 * post the same, which reaches no further than its own frame's height and
 * the reply it stands in. */
const wordSchema = Schema.Struct({
  [FRAMED_WORD]: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("height"),
      height: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
    }),
    Schema.Struct({ kind: Schema.Literals(["wheel", "escape"]) }),
  ]),
});
type Word = (typeof wordSchema.Type)[typeof FRAMED_WORD];
const wordOf = Schema.decodeUnknownOption(wordSchema);

/** Hears each word of a framed page's, by the address its frame loaded: the
 * frame that posted it, never what the message says of itself. */
function onWord(listener: (url: string, word: Word) => void): () => void {
  const heard = ({ data, source }: MessageEvent) => {
    const word = Option.getOrUndefined(wordOf(data))?.[FRAMED_WORD];
    if (!word || !source) return;
    const frames = document.querySelectorAll<HTMLIFrameElement>("iframe.conversation-page-webview");
    const url = [...frames].find((frame) => frame.contentWindow === source)?.getAttribute("src");
    if (url) listener(url, word);
  };
  window.addEventListener("message", heard);
  return () => window.removeEventListener("message", heard);
}

/**
 * The pages agents show, on a page that isn't Matter's window: a phone's or a
 * paired browser's. The conversation's computer serves each beside its MCP
 * Apps' documents (`documents`), under the pages' policy, for a sandboxed
 * frame that shares no origin with Matter.
 */
export const framedPages = (
  apps: AgentBridge["apps"],
  documents: string,
  look: PageLook,
): Pages => ({
  framed: true,
  show: async (html, theme) => {
    const reply = await apps.show({ html, theme, look });
    if (!reply.ok) throw failureError(reply.problem);
    return appDocumentUrl(documents, reply.value);
  },
  drop: (url) => void apps.close(url.slice(url.lastIndexOf("/") + 1)).catch(() => {}),
  heights: (listener) =>
    onWord((url, word) => {
      if (word.kind === "height") listener(url, word.height);
    }),
  wheels: (listener) =>
    onWord((url, word) => {
      if (word.kind === "wheel") listener(url);
    }),
  escapes: (listener) =>
    onWord((url, word) => {
      if (word.kind === "escape") listener(url);
    }),
  look: `${look.font} ${look.shape}`,
});
