import { useLayoutEffect, useRef, useState } from "react";
import {
  type ConversationHost,
  ConversationHostContext,
} from "../../../../src/ui/conversation/host.ts";
import { ConversationTranscript } from "../../../../src/ui/conversation/Transcript.tsx";
import type { QuarkTools } from "../../../../src/ui/conversation/tool-steps.ts";
import { Segmented } from "../../../../src/ui/primitives.tsx";
import { bookings } from "./examples/bookings.tsx";
import { dinners } from "./examples/dinners.tsx";
import type { Example } from "./examples/example.ts";
import { invoices } from "./examples/invoices.tsx";
import { photos } from "./examples/photos.tsx";
import { reviews } from "./examples/reviews.tsx";
import { scenes } from "./examples/scenes.tsx";
import { shop } from "./examples/shop.tsx";

// What the landing shows Matter doing: a plain request, the agent building a
// quark for it as Matter's own conversation draws that, and the quark's
// window, for one of several requests the visitor picks between. Drawn in the
// browser, as conversations that just happened.

const EXAMPLES = [shop, invoices, dinners, bookings, reviews, photos, scenes] as const;

const none = () => undefined;

/** What the transcript asks of Matter's window, as far as an example needs:
 * its quarks' tools read by their titles, as they would in Matter. */
function hostOf(tools: Example["tools"] = {}): ConversationHost {
  const tool: QuarkTools = (name) => {
    const title = tools[name];
    // A quark's tool is matter_<id>_<verb>, and no ID holds an underscore.
    const quark = name.split("_")[1];
    return title && quark ? { title, quark, icon: undefined } : undefined;
  };
  return {
    // An example reaches no computer.
    connection: { computer: "", agent: undefined, confirmations: undefined, base: "" },
    // An example's times read as the reader's language writes them.
    timeFormat: "system",
    allowed: false,
    allowedActions: () => null,
    openAllowed: none,
    openAgents: none,
    engines: none,
    engine: none,
    // A drawing offers no engine's choices.
    engineOptions: async () => ({ options: [] }),
    engineReads: { get: none, subscribe: () => () => {} },
    engineSetup: () => null,
    // Nothing about an engine's setup changes in a drawing.
    setupChanges: { subscribe: () => () => {}, get: () => undefined },
    accessChoice: () => null,
    quarks: { icon: none, senderIcon: none, tool },
  };
}

/** Matter's conversation drawn once and kept as it was drawn: the live one
 * keeps its times current, which an example has no need of, so it gives way to
 * its own markup before the first paint, and nothing runs after. */
function Transcript({ entries, tools }: Pick<Example, "entries" | "tools">) {
  const live = useRef<HTMLDivElement>(null);
  const frozen = useRef<HTMLDivElement>(null);
  const [drawn, setDrawn] = useState<string>();
  useLayoutEffect(() => setDrawn(live.current?.innerHTML), []);
  // As Matter follows a conversation's end: a long one shows its latest turn.
  useLayoutEffect(() => {
    if (drawn !== undefined && frozen.current)
      frozen.current.scrollTop = frozen.current.scrollHeight;
  }, [drawn]);
  if (drawn !== undefined)
    return (
      <div
        className="desk-transcript"
        ref={frozen}
        // biome-ignore lint/security/noDangerouslySetInnerHtml: the markup is Matter's own transcript, just drawn above from fixed entries.
        dangerouslySetInnerHTML={{ __html: drawn }}
      />
    );
  return (
    <div className="desk-transcript" ref={live}>
      <ConversationHostContext.Provider value={hostOf(tools)}>
        <ConversationTranscript
          entries={entries}
          name="Claude"
          onOpenLink={none}
          onOpenAttachment={none}
        />
      </ConversationHostContext.Provider>
    </div>
  );
}

export function Demo() {
  const [shown, setShown] = useState<string>(shop.id);
  const example = EXAMPLES.find(({ id }) => id === shown) ?? shop;
  const { Window } = example;
  return (
    <>
      <div className="desk-pick">
        <Segmented
          label="Example"
          value={example.id}
          options={EXAMPLES.map(({ id, name }) => ({ value: id, label: name }))}
          onChange={setShown}
        />
      </div>
      <div className="desk-room" role="img" aria-label={example.description}>
        {/* Shown, not used: `inert` keeps its buttons out of reach and out of the tab order. */}
        <div className="desk" data-example={example.id} inert>
          <section className="site-window desk-window desk-conversation">
            <header className="site-window-head desk-head">Matter</header>
            <Transcript key={example.id} entries={example.entries} tools={example.tools} />
          </section>
          <section className="site-window desk-window desk-quark">
            <header className="site-window-head desk-head">
              <svg className="desk-icon" viewBox="0 0 16 16" aria-hidden="true">
                {example.icon}
              </svg>
              {example.name}
            </header>
            <Window />
          </section>
        </div>
      </div>
    </>
  );
}
