import { TZ } from "@/lib/salesTargets";

/** Follow-up messages for First free class guests. {first}, {guide}, {class}, {when}, {package}. */
export const FREE_CLASS_TEMPLATES: { key: string; label: string; text: string }[] = [
  {
    key: "feedback",
    label: "How was it? (feedback)",
    text: "Hi {first}! It's One Flow here 🌿 We hope you loved {guide}'s {class} class {when}. How did it feel? We'd love to hear your feedback. If you'd like to come again this week, just reply with a day and we'll book you in.",
  },
  {
    key: "package",
    label: "Start a package",
    text: "Hi {first}, thank you for coming to {guide}'s {class} class {when}! Most people who love their first class start with the {package}. It's better value than drop ins if you come regularly. Shall I set it up for you today?",
  },
  {
    key: "momentum",
    label: "Keep the momentum",
    text: "Hi {first}! How's your body feeling after {class} {when}? The first week is where the habit starts. {guide} is teaching again this week. Shall I hold a spot for you and get you set up on the {package}?",
  },
  {
    key: "regular",
    label: "Came back on drop ins",
    text: "Hi {first}, it's so good to see you back at One Flow! Since you're coming in regularly, the {package} will work out better value than paying per class. Shall I switch you over?",
  },
];

/** Which package to suggest after a free class, from its class type. */
export function packageForClassType(classType: string | null | undefined): string {
  const t = (classType ?? "").toLowerCase();
  if (t.includes("reformer")) return "Reformer Kloof 4";
  if (t.includes("wellzone") || t.includes("sauna")) return "Wellzone 1 Month";
  return "On The Mat 1 Month";
}

/** "today", "yesterday", "on Monday" (this past week) or "on 14 Dec". */
export function whenLabel(iso: string | null, now = new Date()): string {
  if (!iso) return "recently";
  const key = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: TZ });
  const day = (k: string) => Date.UTC(+k.slice(0, 4), +k.slice(5, 7) - 1, +k.slice(8, 10));
  const diff = Math.round((day(key(now)) - day(key(new Date(iso)))) / 86400000);
  if (diff <= 0) return "today";
  if (diff === 1) return "yesterday";
  const d = new Date(iso);
  if (diff < 7) return `on ${d.toLocaleDateString("en-GB", { weekday: "long", timeZone: TZ })}`;
  return `on ${d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: TZ })}`;
}

export function fillTemplate(
  text: string,
  v: { first: string; guide: string; cls: string; when: string; pkg: string },
): string {
  return text
    .replace(/\{first\}/g, v.first)
    .replace(/\{guide\}/g, v.guide)
    .replace(/\{class\}/g, v.cls)
    .replace(/\{when\}/g, v.when)
    .replace(/\{package\}/g, v.pkg);
}
