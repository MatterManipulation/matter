// Matter's page with two computers' Board at one source, in a real browser:
// what each frame shows as the window changes computer, by a row of the
// other computer's.
import { SidebarLayout } from "@matter/ui";
import * as Schema from "effect/Schema";
import { createRoot } from "react-dom/client";
import { saveArea } from "../../../src/home/window-area.ts";
import { MatterApp } from "../../../src/renderer/App.tsx";
import { started } from "../../../src/renderer/window-area.ts";
import type { QuarkUiModule } from "../../../src/sdk/contracts.ts";
import { defineService } from "../../../src/sdk/service.ts";
import { defineUi, type PlaceProps } from "../../../src/sdk/ui.ts";
import { On, useEverywhere, useNavigate } from "../../../src/sdk/window/everywhere.tsx";
import { useLive } from "../../../src/sdk/window/hooks.ts";
import { computer, items, reached, STUDIO, views } from "../../spans-fixture.tsx";
import { HERE, quarkWindow } from "../../window-fixture.ts";
import "../../../src/renderer/index.css";

/** One copy of Board's code, as one computer's package loads it. */
function boardCode(): QuarkUiModule {
  function Row({ item }: { item: { id: string; title: string } }) {
    const navigate = useNavigate<typeof views>();
    return (
      <li>
        <button type="button" onClick={() => navigate("item", { id: item.id })}>
          {item.title}
        </button>
      </li>
    );
  }
  function Side() {
    const everywhere = useEverywhere(items.items);
    return (
      <ul className="board-side">
        {everywhere.flatMap(({ on, read }) =>
          read.state === "ready"
            ? read.value.map((item) => (
                <On key={`${on}/${item.id}`} on={on}>
                  <Row item={item} />
                </On>
              ))
            : [],
        )}
      </ul>
    );
  }
  function Page({ id }: { id?: string }) {
    const listed = useLive(items.items);
    // What no list holds, as a thread's conversation: read as the place mounts.
    useLive(notes.notes);
    const shown = id === undefined ? listed[0] : listed.find((item) => item.id === id);
    return <output className="board-page">{shown?.title}</output>;
  }
  const place = (id?: string) => (
    <SidebarLayout width={230} sidebar={<Side />}>
      <Page {...(id === undefined ? {} : { id })} />
    </SidebarLayout>
  );
  return {
    default: defineUi({
      views,
      components: {
        home: () => place(),
        item: ({ params }: PlaceProps<typeof views, "item">) => place(params.id),
      },
    }),
  };
}

/** A state of Board's no list reads, which each computer answers a little later. */
const notes = defineService("items", { notes: Schema.NullOr(Schema.String) });

const many = (who: string) =>
  Array.from({ length: 40 }, (_, at) => ({ id: `i${at}`, title: `${who} item ${at}` }));
const mac = computer(HERE, "mac", many("Mac"));
const studio = computer(STUDIO, "studio", many("Studio"));
// Its notes come after a few frames, as an answer over a network does.
for (const there of [mac, studio]) {
  const watch = there.matter.watch;
  there.matter.watch = async (quark, service, member, ...rest) => {
    if (member === "notes") await new Promise((done) => setTimeout(done, 80));
    return watch(quark, service, member, ...rest);
  };
}
localStorage.clear();
saveArea(started([quarkWindow("board", 1, HERE)]));
const host = document.body.appendChild(document.createElement("div"));
createRoot(host).render(
  <MatterApp
    bridge={mac.matter}
    agentBridge={mac.agent}
    elsewhere={[reached(studio)]}
    loadQuark={async () => boardCode()}
  />,
);

/** What one frame showed of the window. */
interface Frame {
  readonly side: number;
  readonly page: string;
  readonly head: string | null;
}
let frames: Frame[] = [];
let recording = false;
/** What `selector` shows of its words, only as drawn on screen: a hidden
 * element's `innerText` is still its text. */
const seen = (selector: string) => {
  const element = document.querySelector<HTMLElement>(selector);
  return element?.checkVisibility() ? (element.textContent ?? "").trim() : "";
};
const loop = () => {
  if (recording)
    frames.push({
      side: [...document.querySelectorAll<HTMLElement>(".board-side li")].filter((row) =>
        row.checkVisibility(),
      ).length,
      page: seen(".board-page"),
      head: seen(".window-title-on") || null,
    });
  requestAnimationFrame(loop);
};
requestAnimationFrame(loop);
const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
const button = (label: string, scope: ParentNode = document) =>
  [...scope.querySelectorAll<HTMLButtonElement>("button")].find(
    (each) => each.textContent === label || each.getAttribute("aria-label") === label,
  );

Object.assign(window, {
  /** Once Board's window shows the Mac's items and the Studio's. */
  ready: async () => {
    while (!(seen(".board-page") === "Mac item 0" && button("Studio item 3"))) await frame();
  },
  /** Records each frame for `count` frames around a press of `row`. */
  around: async (row: string, count: number) => {
    frames = [];
    recording = true;
    await frame();
    button(row)?.click();
    for (let at = 0; at < count; at++) await frame();
    recording = false;
    return frames;
  },
});
