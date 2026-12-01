import {
  defineUi,
  type PlaceProps,
  useLive,
  useNavigate,
  useOpen,
  useWindowName,
} from "@matter/sdk/window";
import { Button, Icon, ListState, Tooltip } from "@matter/ui";
import { readingService } from "../src/service.js";
import "./styles.css";
import { views } from "./views.js";

function List() {
  const navigate = useNavigate<typeof views>();
  const open = useOpen<typeof views>();
  const live = useLive(readingService.state);
  return (
    <ul className="reading-list">
      {live.entries.map((entry) => (
        <li key={entry.id}>
          {/* navigate moves this window; open brings the person to the place in
              another of the quark's windows, the one already there or a new one. */}
          <Button
            variant="ghost"
            className="reading-title"
            onClick={() => navigate("entry", { id: entry.id })}
          >
            {entry.title}
          </Button>
          <Tooltip label={`Open ${entry.title} beside`}>
            <Button
              size="xs"
              variant="ghost"
              aria-label={`Open ${entry.title} beside`}
              icon={<Icon name="ownWindow" />}
              onClick={() => open("entry", { id: entry.id })}
            />
          </Tooltip>
        </li>
      ))}
    </ul>
  );
}

function Entry({ params }: PlaceProps<typeof views, "entry">) {
  const navigate = useNavigate<typeof views>();
  const live = useLive(readingService.state);
  const entry = live.entries.find((item) => item.id === params.id);
  // The window's tab, its title bar and agents read it as the entry it shows.
  useWindowName(entry?.title);
  const back = (
    <Button size="sm" variant="ghost" onClick={() => navigate("list", {})}>
      All entries
    </Button>
  );
  if (!entry) return <ListState>That entry is gone. {back}</ListState>;
  return (
    <article className="reading-entry">
      {back}
      <h1>{entry.title}</h1>
      <p>{entry.note}</p>
    </article>
  );
}

export default defineUi({
  views,
  components: { list: List, entry: Entry },
});
