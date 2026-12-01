import { defineUi, type PlaceProps, useLive, useNavigate } from "@matter/sdk/window";
import { Button, ListState } from "@matter/ui";
import { Documents } from "../src/service.js";
import { views } from "./views.js";

function List() {
  const navigate = useNavigate<typeof views>();
  const { archived } = useLive(Documents.state);
  if (archived) return <ListState>No documents.</ListState>;
  return <Button onClick={() => navigate("document", { id: "welcome" })}>Welcome</Button>;
}

function Document({ params }: PlaceProps<typeof views, "document">) {
  const { archived } = useLive(Documents.state);
  if (params.id !== "welcome") return <ListState>This document is gone.</ListState>;
  return (
    <ListState>{archived ? "This document is archived." : "Welcome to your documents."}</ListState>
  );
}

export default defineUi({ views, components: { documents: List, document: Document } });
