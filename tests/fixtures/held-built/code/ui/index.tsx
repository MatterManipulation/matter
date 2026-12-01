// A window that holds two things: a terminal of its computer's Terminal, and
// a gluon of its own quark, drawn by this same bundle.
import { defineUi, useNavigate } from "@matter/sdk/window";
import { GluonBox } from "@matter/ui";
import { useState } from "react";
import { views } from "./views.js";

function Pinned({ id }: { id: string }) {
  const navigate = useNavigate<typeof views>();
  const [tried, setTried] = useState("");
  return (
    <article className="held-pinned">
      <button
        type="button"
        onClick={() => {
          try {
            navigate("terminals", {});
            setTried("moved");
          } catch {
            setTried("refused");
          }
        }}
      >
        Go from {id}
      </button>
      <span className="pinned-tried">{tried}</span>
    </article>
  );
}

function Thread({ params }: { params: { terminal?: string } }) {
  if (params.terminal === undefined) return <p>No terminal</p>;
  return (
    <section className="code-thread">
      <GluonBox
        gluon={{
          quark: { id: "terminal", installation: params.terminal, title: "Terminal" },
          kind: "terminal",
          id: "t1",
          title: "Shell",
        }}
      />
      <GluonBox
        gluon={{
          quark: {
            id: "code",
            installation: params.terminal.replace("terminal", "code"),
            title: "Code",
          },
          kind: "pinned",
          id: "p1",
          title: "Pinned",
        }}
      />
    </section>
  );
}

export default defineUi({
  views,
  components: {
    thread: Thread,
    terminals: () => <p>In use</p>,
    pin: () => <p>A pinned thread</p>,
    pinned: Pinned,
  },
});
