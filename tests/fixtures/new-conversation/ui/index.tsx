import { defineUi } from "@matter/sdk/window";
import { MenuField, NewConversation, type NewConversationSent } from "@matter/ui";
import { useState } from "react";
import "./styles.css";
import { views } from "./views.js";

/** A start page: the box, a control of the quark's own beside the picker,
 * and what the quark was handed, as a backend would take it. */
function Start() {
  const [where, setWhere] = useState("atlas");
  const [sent, setSent] = useState<NewConversationSent>();
  return (
    <div className="new-conversation-example">
      <h1>Start a thread</h1>
      {sent && (
        <p role="status">
          Handed to {sent.engine}: {sent.message.text}
        </p>
      )}
      <NewConversation
        draft="start"
        label="New thread"
        placeholder="What should it do?"
        controls={
          <MenuField
            label="Repository"
            value={where}
            options={[
              { value: "atlas", label: "atlas" },
              { value: "matter", label: "matter" },
            ]}
            onChange={setWhere}
          />
        }
        onSend={async (each) => setSent(each)}
      />
    </div>
  );
}

export default defineUi({ views, components: { main: Start } });
