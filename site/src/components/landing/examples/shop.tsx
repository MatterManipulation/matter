import { Button } from "../../../../../src/ui/primitives.tsx";
import { built, conversation, type Example } from "./example.ts";

const PRODUCTS = [
  { name: "Oat milk", unit: "1 L", left: 4, reorder: 12, order: 24, supplier: "Hill Farm" },
  {
    name: "Sourdough loaf",
    unit: "800 g",
    left: 3,
    reorder: 8,
    order: 10,
    supplier: "Brightwater Bakery",
  },
  {
    name: "Free-range eggs",
    unit: "dozen",
    left: 18,
    reorder: 10,
    order: 0,
    supplier: "Hill Farm",
  },
  {
    name: "Coffee beans",
    unit: "1 kg",
    left: 2,
    reorder: 4,
    order: 6,
    supplier: "Coastal Roasters",
  },
  { name: "Butter", unit: "250 g", left: 5, reorder: 8, order: 12, supplier: "Hill Farm" },
] as const;

const ORDER = PRODUCTS.filter((product) => product.order > 0);
const SUPPLIERS = [...new Set(ORDER.map((product) => product.supplier))];

function Window() {
  return (
    <div className="ex ex-shop">
      <div className="shop-head">
        <span className="ex-title">Stock</span>
        <span className="ex-quiet">46 products</span>
      </div>
      <ul className="ex-rows shop-products">
        {PRODUCTS.map((product) => {
          const low = product.left < product.reorder;
          return (
            <li key={product.name} data-low={low ? "" : undefined}>
              <span className="shop-product">
                <span className="shop-name">{product.name}</span>{" "}
                <span className="ex-quiet">{product.unit}</span>
              </span>
              <span className="shop-supplier ex-quiet">{product.supplier}</span>
              <span className="shop-level" aria-hidden="true">
                <span
                  style={{ width: `${Math.min(1, product.left / (product.reorder * 2)) * 100}%` }}
                />
                <span className="shop-mark" />
              </span>
              <span className="shop-left">{product.left} left</span>
            </li>
          );
        })}
      </ul>
      <div className="shop-order">
        <span className="ex-title">Friday's order</span>
        <Button size="sm" variant="primary">
          Copy orders
        </Button>
      </div>
      <ul className="shop-suppliers">
        {SUPPLIERS.map((supplier) => (
          <li key={supplier}>
            <span className="shop-from">{supplier}</span>
            <span className="shop-lines">
              {ORDER.filter((product) => product.supplier === supplier).map((product) => (
                <span key={product.name}>
                  {product.name} <span className="ex-quiet">× {product.order}</span>
                </span>
              ))}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export const shop: Example = {
  id: "shop",
  name: "Shop",
  icon: (
    <>
      <path d="M2 6.5 3 2.5h10l1 4" />
      <path d="M2 6.5a2 2 0 0 0 4 0 2 2 0 0 0 4 0 2 2 0 0 0 4 0" />
      <path d="M3 8.5v5h10v-5" />
      <path d="M6.5 13.5V10h3v3.5" />
    </>
  ),
  description: "Shop tracks stock and groups Friday's order by supplier.",
  entries: conversation(
    {
      ask: "I run a small shop. Keep my stock: what's left of each product, and what to reorder on Friday.",
      attachments: [{ id: "stock", name: "stock.csv" }],
      steps: built("shop", "starter", [
        "quark.json",
        "src/stock.ts",
        "src/import.ts",
        "ui/index.tsx",
      ]),
      reply:
        "Shop is open beside this window with your 46 products. Anything under its reorder level goes on **Friday's order**.",
    },
    {
      ask: "Add each product's supplier, and split Friday's order by supplier.",
      steps: [
        ["Edit shop/src/stock.ts", "edit"],
        ["Edit shop/ui/index.tsx", "edit"],
        ["Run shop's tests", "execute"],
        { tool: "matter_quark_install_folder" },
      ],
      reply: "Friday's order is now grouped by supplier.",
    },
  ),
  Window,
};
