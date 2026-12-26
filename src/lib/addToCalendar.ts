import {
  STUDIO_AREA,
  STUDIO_BRANCH_FULL,
  STUDIO_MAPS_URL,
  cachedStudioPlace,
  loadStudioPlace,
} from "@/components/StudioLocation";

/** "Add to calendar" for a booked class: an .ics file opens straight in Apple, Google and Outlook calendars. */
export type CalendarClass = {
  id: string;
  title: string;
  startsAt: string | Date;
  endsAt?: string | Date | null;
  location?: string | null;
  guide?: string | null;
};

function icsDate(d: Date) {
  return d
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
}

function esc(s: string) {
  return s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");
}

// Load the address early so it's ready when someone taps "Add to calendar".
if (typeof window !== "undefined") void loadStudioPlace();

export function addClassToCalendar(c: CalendarClass) {
  const start = new Date(c.startsAt);
  const end = c.endsAt ? new Date(c.endsAt) : new Date(start.getTime() + 60 * 60 * 1000);
  const address = cachedStudioPlace()?.address || `${STUDIO_AREA}, Cape Town`;
  const room =
    c.location?.trim() && c.location.trim() !== "One Flow Studio" ? ` (${c.location.trim()})` : "";
  const where = `${STUDIO_BRANCH_FULL}${room}, ${address}`;
  const notes = [
    `📍 ${STUDIO_BRANCH_FULL}, ${address}`,
    `Directions: ${STUDIO_MAPS_URL}`,
    c.guide ? `With ${c.guide}` : null,
    /reformer/i.test(c.title) ? "Please remember to bring grippy socks." : null,
    "Please check in at the front desk when you arrive.",
  ]
    .filter(Boolean)
    .join("\n");
  const ics = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//One Flow//Bookings//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${c.id}@oneflow`,
    `DTSTAMP:${icsDate(new Date())}`,
    `DTSTART:${icsDate(start)}`,
    `DTEND:${icsDate(end)}`,
    `SUMMARY:${esc(c.title)}`,
    `LOCATION:${esc(where)}`,
    `URL:${STUDIO_MAPS_URL}`,
    `DESCRIPTION:${esc(notes)}`,
    "BEGIN:VALARM",
    "TRIGGER:-PT60M",
    "ACTION:DISPLAY",
    `DESCRIPTION:${esc(c.title)} in 1 hour`,
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  const blob = new Blob([ics], { type: "text/calendar;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${
    c.title
      .replace(/[^\w ]+/g, "")
      .trim()
      .replace(/\s+/g, "-") || "class"
  }.ics`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
