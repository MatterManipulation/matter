import { Button, StatusDot } from "../../../../../src/ui/primitives.tsx";
import { built, conversation, type Example } from "./example.ts";

const DAY_MS = 86_400_000;

/** A reminder goes by text at 18:00 the day before. Just built, it has sent none. */
type Reminder = { texts: string } | { noNumber: true };

interface Appointment {
  at: string;
  client: string;
  service: string;
  reminder: Reminder;
}

/** A day from today by its weekday, as the visitor's own week runs. */
const weekday = (days: number) =>
  new Date(Date.now() + days * DAY_MS).toLocaleDateString("en", { weekday: "long" });

/** The next three days with appointments. */
const DAYS: readonly { day: string; appointments: readonly Appointment[] }[] = [
  {
    day: "Tomorrow",
    appointments: [
      {
        at: "9:30",
        client: "Ines Wilder",
        service: "Full colour · 2 h",
        reminder: { texts: "today at 18:00" },
      },
      {
        at: "12:00",
        client: "Hattie Brook",
        service: "Fringe trim · 15 min",
        reminder: { texts: "today at 18:00" },
      },
      {
        at: "13:00",
        client: "Juno Park",
        service: "Balayage · 3 h",
        reminder: { texts: "today at 18:00" },
      },
      {
        at: "16:30",
        client: "Oskar Lind",
        service: "Blow-dry · 45 min",
        reminder: { noNumber: true },
      },
    ],
  },
  {
    day: weekday(2),
    appointments: [
      {
        at: "10:00",
        client: "Lena Marsh",
        service: "Cut and colour · 2 h 30 min",
        reminder: { texts: "tomorrow at 18:00" },
      },
      {
        at: "14:00",
        client: "Maren Holt",
        service: "Cut and blow-dry · 1 h",
        reminder: { texts: "tomorrow at 18:00" },
      },
    ],
  },
  {
    day: weekday(3),
    appointments: [
      {
        at: "16:30",
        client: "Tomás Reyes",
        service: "Gents' cut · 30 min",
        reminder: { texts: `${weekday(2)} at 18:00` },
      },
    ],
  },
];

function ReminderState({ reminder }: { reminder: Reminder }) {
  if ("noNumber" in reminder)
    return (
      <span className="bookings-reminder" data-state="missing">
        <StatusDot tone="warn" />
        No mobile number
        <Button size="xs">Add</Button>
      </span>
    );
  return (
    <span className="bookings-reminder" data-state="waiting">
      <span className="bookings-ring" />
      Texts {reminder.texts}
    </span>
  );
}

function Window() {
  return (
    <div className="ex ex-bookings">
      {DAYS.map(({ day, appointments }, index) => (
        <section key={day} className="bookings-day" data-next={index === 0 ? "" : undefined}>
          <h4 className="bookings-date">{day}</h4>
          <ul className="ex-rows">
            {appointments.map((appointment) => (
              <li key={appointment.at} className="bookings-appointment">
                <span className="bookings-time">{appointment.at}</span>
                <span className="bookings-who">
                  <span className="bookings-client">{appointment.client}</span>
                  <span className="bookings-service">{appointment.service}</span>
                </span>
                <ReminderState reminder={appointment.reminder} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

export const bookings: Example = {
  id: "bookings",
  name: "Bookings",
  icon: (
    <>
      <rect x="2" y="3" width="12" height="11" rx="1.5" />
      <path d="M2 6.5h12M5 1.5v3M11 1.5v3M5.5 10.2 7 11.7l3.5-3.2" />
    </>
  ),
  description:
    "Bookings lists appointments and when each client's reminder will be sent. One client needs a mobile number.",
  entries: conversation({
    ask: "Keep my appointments, and remind each client the day before.",
    steps: built("bookings", "settings", [
      "quark.json",
      "src/appointments.ts",
      "src/reminders.ts",
      "src/texts.ts",
      "ui/index.tsx",
    ]),
    reply:
      "Bookings is open beside this window. Once you turn on **Text clients** on its page in Settings, it texts each client the day before.",
  }),
  Window,
};
