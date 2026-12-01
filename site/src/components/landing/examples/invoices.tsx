import { Button, Pill } from "../../../../../src/ui/primitives.tsx";
import { conversation, type Example } from "./example.ts";

const RATE = 85;

const DRAFTS = [
  { number: "2026-031", client: "Northwind Studio", hours: 32.5, work: "Brand site, second round" },
  { number: "2026-032", client: "Halden & Co", hours: 18, work: "Annual report layout" },
  { number: "2026-033", client: "Marlow Books", hours: 9.5, work: "Spring catalogue covers" },
] as const;

const EARLIER = [
  { month: "September", count: 3, total: 4420 },
  { month: "August", count: 2, total: 3187.5 },
] as const;

const euros = (amount: number) =>
  amount.toLocaleString("en", { style: "currency", currency: "EUR", minimumFractionDigits: 2 });

const TOTAL = DRAFTS.reduce((sum, { hours }) => sum + hours * RATE, 0);

function Window() {
  return (
    <div className="ex ex-invoices">
      <div className="invoices-head">
        <span className="ex-title">October</span>
        <span className="invoices-send">
          <span className="invoices-total">{euros(TOTAL)}</span>
          <Button size="sm" variant="primary">
            Send all
          </Button>
        </span>
      </div>
      <ul className="ex-rows invoices-list">
        {DRAFTS.map((draft) => (
          <li key={draft.number}>
            <span className="invoices-client">
              <span className="invoices-name">{draft.client}</span>
              <span className="ex-quiet">{draft.work}</span>
            </span>
            <span className="invoices-hours">
              {draft.hours} h <span className="ex-quiet">× {euros(RATE)}</span>
            </span>
            <span className="invoices-amount">{euros(draft.hours * RATE)}</span>
            <Pill variant="ghost">Draft</Pill>
          </li>
        ))}
      </ul>
      <p className="invoices-from ex-quiet">
        From <span className="invoices-held">Hours · October</span>
      </p>
      <h4 className="ex-label">Earlier</h4>
      <ul className="ex-rows invoices-earlier">
        {EARLIER.map((month) => (
          <li key={month.month}>
            <span className="invoices-name">{month.month}</span>
            <span className="ex-quiet">{month.count} invoices</span>
            <span className="invoices-amount">{euros(month.total)}</span>
            <Pill variant="success">Paid</Pill>
          </li>
        ))}
      </ul>
    </div>
  );
}

export const invoices: Example = {
  id: "invoices",
  name: "Invoices",
  icon: (
    <>
      <path d="M4 1.5h5.5L12 4v10.5H4Z" />
      <path d="M9.5 1.5V4H12" />
      <path d="M6 8h4M6 10.5h4" />
    </>
  ),
  description:
    "Three invoice drafts from October's recorded hours, totalling €5,100, with Send all.",
  entries: conversation({
    ask: "Draft each client's invoice from the hours I logged this month.",
    steps: [
      { tool: "matter_hours_month" },
      { tool: "matter_invoices_draft" },
      { tool: "matter_invoices_draft" },
      { tool: "matter_invoices_draft" },
      { tool: "matter_window_open" },
    ],
    reply:
      "Three drafts wait in **Invoices**, one for each client, from October in **Hours**. Check them, then **Send all**.",
  }),
  tools: {
    matter_hours_month: "Read a month's hours",
    matter_invoices_draft: "Draft an invoice",
  },
  Window,
};
