import type { CardPropsOf } from "@matter/sdk/window";
import { defineUi } from "@matter/sdk/window";
import { views } from "./views.js";

/** What was sent, in the conversation, under the call that sent it. */
function Sent({ result }: CardPropsOf<typeof views, "sent">) {
  return (
    <p>
      Sent to <strong>{result.to}</strong>: {result.text}
    </p>
  );
}

export default defineUi({
  views,
  components: { sent: Sent },
});
