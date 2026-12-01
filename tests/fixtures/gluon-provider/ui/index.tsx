import type { GluonProps, PlaceProps } from "@matter/sdk/window";
import { defineUi } from "@matter/sdk/window";
import { views } from "./views.js";

function Item({ params }: PlaceProps<typeof views, "item">) {
  return <p>Item {params.id}</p>;
}
function ShelfItem({ id }: GluonProps) {
  return <p>Held {id}</p>;
}

export default defineUi({
  views,
  components: { shelf: () => <p>Shelf</p>, item: Item, "shelf-item": ShelfItem },
});
