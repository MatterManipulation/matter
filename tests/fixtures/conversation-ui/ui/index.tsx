import { defineUi } from "@matter/sdk/window";
import { ConversationFixture } from "./conversation.tsx";
import "./styles.css";
import { views } from "./views.js";

export default defineUi({ views, components: { main: ConversationFixture } });
