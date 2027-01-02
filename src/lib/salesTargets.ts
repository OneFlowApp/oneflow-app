import { supabase } from "@/lib/supabase";
import { fetchAllRows } from "@/lib/fetchAllRows";
import {
  DESK_SINGLE_CLASS_FILTERS,
  dropInRoomFor,
  groupCreditSales,
  saleTime,
  type SaleCreditRow,
} from "@/lib/salesCounting";
import {
  civilAddDaysYmd,
  dayBoundsForDateKey,
  STUDIO_TIMEZONE,
  ymdInTimeZone,
} from "@/lib/timezone";

export const TZ = STUDIO_TIMEZONE;

export type TargetLine = {
  product_id: string;
  target: number;
  line_kind: "package" | "drop_in";
  drop_in_room: "mat" | "reformer" | "wellzone" | null;
  push_first: boolean;
  sort: number;
};

export type TargetGroup = {
  group_key: string;
  label: string;
  target: number;
  owner_id: string | null;
  sort: number;
};

/** "2027-01" → first and last day keys, day count. */
export function monthInfo(monthKey: string) {
  const [y, m] = monthKey.split("-").map(Number);
  const first = `${monthKey}-01`;
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const last = `${monthKey}-${String(days).padStart(2, "0")}`;
  return { first, last, days };
}

export function monthKeyOf(dateKey: string): string {
  return dateKey.slice(0, 7);
}

export function addMonths(monthKey: string, delta: number): string {
  const [y, m] = monthKey.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function monthLabel(monthKey: string): string {
  const [y, m] = monthKey.split("-").map(Number);
  return new Intl.DateTimeFormat("en-GB", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(y, m - 1, 1)));
}

export function rangeIso(fromDateKey: string, toDateKey: string) {
  return {
    startUtcIso: dayBoundsForDateKey(fromDateKey, TZ).startUtcIso,
    endUtcIso: dayBoundsForDateKey(toDateKey, TZ).endUtcIso,
  };
}

/** Monday of the week containing dateKey (studio time). */
export function mondayOf(dateKey: string): string {
  const [y, m, d] = dateKey.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 = Sunday
  return civilAddDaysYmd(dateKey, -((dow + 6) % 7));
}

/** One counted sale: which product, and when (studio date key). */
export type CountedSale = { productId: string | null; dateKey: string };
/** One single class paid at the desk: which drop-in it counts towards, and when. */
export type DeskSingle = { room: "mat" | "reformer" | "wellzone"; dateKey: string };

type CreditRow = SaleCreditRow & { refunded_at: string | null };

/** All sales and desk single classes between two studio dates (inclusive). */
export async function loadSales(
  fromDateKey: string,
  toDateKey: string,
): Promise<{
  sales: CountedSale[];
  deskSingles: DeskSingle[];
  error: string | null;
}> {
  const { startUtcIso, endUtcIso } = rangeIso(fromDateKey, toDateKey);
  const [creditsRes, singlesRes] = await Promise.all([
    fetchAllRows<CreditRow>((a, b) =>
      supabase
        .from("user_credits")
        .select(
          "id, purchased_at, created_at, refunded_at, yoco_payment_id, profile_id, product_id, product_name, amount_paid_zar, products ( price_zar )",
        )
        .or(
          `and(purchased_at.gte.${startUtcIso},purchased_at.lte.${endUtcIso}),and(created_at.gte.${startUtcIso},created_at.lte.${endUtcIso})`,
        )
        .is("refunded_at", null)
        .order("id")
        .range(a, b),
    ),
    fetchAllRows<{ paid_at: string; classes: unknown }>((a, b) =>
      supabase
        .from("bookings")
        .select("paid_at, classes ( class_type, location )")
        .gte("paid_at", startUtcIso)
        .lte("paid_at", endUtcIso)
        .gt("paid_amount_zar", DESK_SINGLE_CLASS_FILTERS.minAmountExclusive)
        .not("paid_where", "ilike", DESK_SINGLE_CLASS_FILTERS.notPaidWhereLike[0])
        .not("paid_where", "ilike", DESK_SINGLE_CLASS_FILTERS.notPaidWhereLike[1])
        .order("id")
        .range(a, b),
    ),
  ]);
  const err = creditsRes.error ?? singlesRes.error;
  const grouped = groupCreditSales((creditsRes.data ?? []) as CreditRow[], startUtcIso, endUtcIso);
  const sales: CountedSale[] = grouped.map((g) => ({
    productId: g.product_id,
    dateKey: ymdInTimeZone(saleTime(g) ?? g.created_at ?? new Date().toISOString(), TZ),
  }));
  const deskSingles: DeskSingle[] = (
    (singlesRes.data ?? []) as { paid_at: string; classes: unknown }[]
  ).map((r) => {
    const c = (Array.isArray(r.classes) ? r.classes[0] : r.classes) as {
      class_type?: string | null;
      location?: string | null;
    } | null;
    return {
      room: dropInRoomFor(c?.class_type, c?.location),
      dateKey: ymdInTimeZone(r.paid_at, TZ),
    };
  });
  return {
    sales,
    deskSingles,
    error: err ? String((err as { message?: string }).message ?? err) : null,
  };
}

/**
 * Count sales per target line between two studio dates (inclusive).
 * Aliases (e.g. Continuous access) count as their target package. Anything else is "other".
 */
export function tally(
  lines: TargetLine[],
  aliases: Map<string, string>,
  data: { sales: CountedSale[]; deskSingles: DeskSingle[] },
  fromDateKey: string,
  toDateKey: string,
): { byProduct: Map<string, number>; other: number } {
  const byProduct = new Map<string, number>(lines.map((l) => [l.product_id, 0]));
  const roomLine = new Map<string, string>();
  for (const l of lines)
    if (l.line_kind === "drop_in" && l.drop_in_room) roomLine.set(l.drop_in_room, l.product_id);
  let other = 0;
  const inRange = (k: string) => k >= fromDateKey && k <= toDateKey;
  for (const s of data.sales) {
    if (!inRange(s.dateKey)) continue;
    const id = s.productId ? (aliases.get(s.productId) ?? s.productId) : null;
    if (id && byProduct.has(id)) byProduct.set(id, (byProduct.get(id) ?? 0) + 1);
    else other += 1;
  }
  for (const d of data.deskSingles) {
    if (!inRange(d.dateKey)) continue;
    const id = roomLine.get(d.room);
    if (id) byProduct.set(id, (byProduct.get(id) ?? 0) + 1);
  }
  return { byProduct, other };
}

/** Today's number: what's left of the month target spread over the days left (incl. today), rounded up. */
export function perDay(target: number, soldBeforeToday: number, daysLeftInclToday: number): number {
  if (daysLeftInclToday <= 0) return 0;
  return Math.max(0, Math.ceil((target - soldBeforeToday) / daysLeftInclToday));
}

/** Weekly target = month target × 7 ÷ days in the month, rounded. */
export function weeklyTarget(monthTarget: number, daysInMonth: number): number {
  return Math.round((monthTarget * 7) / daysInMonth);
}

/** Who is in each contact group, in one line (shown under the group name). */
export const GROUP_HELP: Record<string, string> = {
  free_class_guests: "Came to their free first class recently and hasn't bought a package",
  drop_in_clients:
    "Bought a drop in in the last 60 days and has no package (not free class guests)",
  never_came: "Signed up before this month and has never been to a class",
  stopped_coming: "Has been before, but not in the last 30 days, and has no package",
  new_signups: "Created an app account this month, not been to a class yet",
  members_friends: "Invited to a class by a member this month",
};

/** Who is in each group, step by step (Set targets → tap a group). */
export const GROUP_STEPS: Record<string, string[]> = {
  free_class_guests: [
    "Came to their free first class in the 45 days before the 1st, or this month.",
    "Had no package on the 1st.",
    "Joins the day they come to their free class, so the list grows through the month.",
    "The aim: contact them within a day or two of their first class, while it's fresh, and move them onto a package.",
  ],
  drop_in_clients: [
    "Bought a single class (drop in), online or at the Longkloof desk, in the last 60 days.",
    "Had no package at the time.",
    "Checked on the 1st and again every day, so new drop in clients join during the month.",
    "The aim: move them onto a package.",
  ],
  never_came: [
    "Created an account in the app before this month and finished their profile.",
    "Has never attended a class and never bought a pass. The free first class doesn't count as a pass.",
    "The aim: get them to their first class, then onto a package.",
  ],
  stopped_coming: [
    "Has attended at least one class before.",
    "Hasn't attended a class in the last 30 days.",
    "Has no package.",
    "Checked on the 1st and again every day, so someone whose last visit passes 30 days mid-month joins.",
  ],
  new_signups: [
    "A sign-up is someone who creates an account in the One Flow app this month and finishes their profile (name, phone and birthday).",
    "Staff accounts don't count.",
    "Starts at 0 on the 1st and grows as people sign up.",
    "Once they come to their free class, they move to First free class guests.",
  ],
  members_friends: [
    "A member invites a friend to a class in the app this month.",
    "The friend already has an app account (that's how the invite reaches them).",
    "Left out if the friend declined, the invite was cancelled, or they already had a package.",
    "Starts at 0 on the 1st and grows as members invite friends.",
  ],
};

/** What to say when contacting someone in the group. */
export const GROUP_SCRIPT: Record<string, string> = {
  free_class_guests:
    "Say: how was your first class? Most people start with a monthly package. Shall I set one up for you?",
  drop_in_clients:
    "Say: you've been coming in a lot. A package works out cheaper than drop ins. Shall I set one up for you?",
  never_came: "Say: we'd love to see you for your first class. Which day suits you this week?",
  stopped_coming: "Say: we've missed you. Which class can I book you into this week?",
  new_signups: "Say: welcome to One Flow! Which class can I book you into this week?",
  members_friends:
    "Say: your friend loves their classes here. Want to join them for one this week?",
};

/** An online sale is credited to whoever marked them Contacted within this many days before. */
export const CONTACT_CREDIT_DAYS = 7;

export type GroupPerson = {
  profile_id: string;
  full_name: string | null;
  phone: string | null;
  signed_up_at: string | null;
  last_visit_at: string | null;
  contacted_by_name: string | null;
  contacted_by: string | null;
  contacted_at: string | null;
  bought_name: string | null;
  bought_at: string | null;
  sold_online: boolean | null;
  /** Who gets the sale: a staff name, or "Online". */
  credit_name: string | null;
  counts: boolean;
  /** Their free first class (First free class guests). */
  free_class_at?: string | null;
  free_class_name?: string | null;
  free_class_guide?: string | null;
  free_class_type?: string | null;
};

export type GroupSummary = Record<string, { people: number; counted: number; online: number }>;

/** Not contacted first (most recent visit first), then contacted, then bought. */
export function sortGroupPeople(people: GroupPerson[]): GroupPerson[] {
  const rank = (p: GroupPerson) => (p.bought_at ? 2 : p.contacted_at ? 1 : 0);
  return [...people].sort((a, b) => {
    const r = rank(a) - rank(b);
    if (r !== 0) return r;
    const la = a.last_visit_at ?? a.signed_up_at ?? "";
    const lb = b.last_visit_at ?? b.signed_up_at ?? "";
    return lb.localeCompare(la);
  });
}

/** How sales are counted and credited, for the team (Sales target page, no rand). */
export const HOW_SALES_COUNT: string[] = [
  "Sales count from online purchases in the app and packages loaded at the Longkloof desk. Comps, staff passes and De Waterkant sales don't count.",
  "This week runs Monday to Sunday. The weekly number is the month's target spread evenly over the days.",
  "Tap a group to see the people in it. Message them, then tap Contacted.",
  "Every package sale from a group counts. A desk sale goes to whoever is chosen in 'Sold by' when loading the package. An online sale within 7 days of a Contacted tap goes to whoever contacted them. Any other online sale shows as Online.",
];

/** Groups filled by things that happen during the month, so size them from last month. */
const EVENT_GROUPS = new Set(["free_class_guests", "new_signups", "members_friends"]);

export type TargetAnalysis = {
  monthRevenue: { month: string; zar: number }[];
  avgRevenue: number;
  growthPct: number | null;
  mix: { id: string; avg: number; share: number }[];
  recLines: Map<string, number>;
  recBringsIn: number;
  renewalsLast: number;
  recGroups: Map<string, number>;
  groupRows: {
    key: string;
    people: number;
    lastRate: number | null;
    expected: number;
    rec: number;
  }[];
  notes: string[];
};

const rand = (n: number) => `R${Math.round(n).toLocaleString("en-ZA").replace(/,/g, " ")}`;

/**
 * Plain arithmetic on the last three months (no guessing):
 * 1. Revenue = units sold × list price, per month.
 * 2. Package targets = each package's 3-month average × (goal ÷ average revenue), rounded,
 *    then topped up on the biggest earner until the goal is covered.
 * 3. Renewals = last month's package sales from people in none of the groups.
 * 4. Groups share what's left, in proportion to what each would bring at last month's rate.
 */
export function analyseTargets(input: {
  goal: number;
  lines: TargetLine[];
  prices: Map<string, number>;
  names: Map<string, string>;
  history: { month: string; sold: Map<string, number> }[];
  groups: TargetGroup[];
  thisSizes: GroupSummary | null;
  lastSizes: GroupSummary | null;
}): TargetAnalysis {
  const { goal, lines, prices, names, history, groups, thisSizes, lastSizes } = input;
  const price = (id: string) => prices.get(id) ?? 0;
  const name = (id: string) => names.get(id) ?? "Package";
  const notes: string[] = [];

  const monthRevenueAll = history.map((h) => ({
    month: h.month,
    zar: lines.reduce((s, l) => s + (h.sold.get(l.product_id) ?? 0) * price(l.product_id), 0),
  }));
  // Months with no sales at all (e.g. before app sales started) would drag the average down.
  const counted = history.filter((_, i) => monthRevenueAll[i].zar > 0);
  const skipped = monthRevenueAll.filter((m) => m.zar === 0).map((m) => m.month);
  const monthRevenue = monthRevenueAll;
  const n = Math.max(1, counted.length);
  const avgOf = (id: string) => counted.reduce((s, h) => s + (h.sold.get(id) ?? 0), 0) / n;
  const avgRevenue = monthRevenueAll.reduce((s, m) => s + m.zar, 0) / n;
  const growthPct = avgRevenue > 0 ? Math.round(((goal - avgRevenue) / avgRevenue) * 100) : null;

  const mix = lines
    .map((l) => ({
      id: l.product_id,
      avg: avgOf(l.product_id),
      share: avgRevenue > 0 ? (avgOf(l.product_id) * price(l.product_id)) / avgRevenue : 0,
    }))
    .sort((a, b) => b.share - a.share);

  // Package targets. Lines with no sales history keep their target, and what they bring in
  // comes off the goal first, so the total lands on the goal.
  const recLines = new Map<string, number>();
  let fixedZar = 0;
  for (const l of lines) {
    if (avgOf(l.product_id) === 0) {
      recLines.set(l.product_id, l.target);
      fixedZar += l.target * price(l.product_id);
    }
  }
  const f = avgRevenue > 0 ? Math.max(0, goal - fixedZar) / avgRevenue : 1;
  for (const l of lines) {
    const a = avgOf(l.product_id);
    if (a > 0) recLines.set(l.product_id, Math.round(a * f));
  }
  const total = () =>
    lines.reduce((s, l) => s + (recLines.get(l.product_id) ?? 0) * price(l.product_id), 0);
  const topPackage = mix.find(
    (m) => lines.find((l) => l.product_id === m.id)?.line_kind === "package",
  );
  for (let i = 0; i < 500 && topPackage && price(topPackage.id) > 0 && total() < goal; i++) {
    recLines.set(topPackage.id, (recLines.get(topPackage.id) ?? 0) + 1);
  }
  const recBringsIn = total();

  // Notes on the goal and the mix.
  const last = monthRevenue[monthRevenue.length - 1];
  if (skipped.length) {
    notes.push(
      `${skipped.map((m) => monthLabel(m).split(" ")[0]).join(" and ")} had no sales recorded in the app, so ${skipped.length === 1 ? "it's" : "they're"} left out of the average.`,
    );
  }
  if (growthPct != null && growthPct >= 100) {
    notes.push(
      `Check this first: the goal is ${(goal / avgRevenue).toFixed(1)} times what the app recorded in an average month. If the goal includes sales the app doesn't count (De Waterkant, events, the café), lower it to Longkloof app and desk sales only. If desk sales aren't being loaded as "Here, at the Longkloof desk", they won't show here either.`,
    );
  }
  if (growthPct != null) {
    notes.push(
      `Your last 3 months averaged ${rand(avgRevenue)} a month${last ? ` (${monthLabel(last.month).split(" ")[0]}: ${rand(last.zar)})` : ""}. ${rand(goal)} is ${growthPct >= 0 ? `${growthPct}% more` : `${Math.abs(growthPct)}% less`} than the average.`,
    );
  }
  const top3 = mix.filter((m) => m.share > 0).slice(0, 3);
  if (top3.length) {
    notes.push(
      `${top3.map((m) => name(m.id)).join(", ")} bring in ${Math.round(top3.reduce((s, m) => s + m.share, 0) * 100)}% of revenue, so most of the growth has to come from them.`,
    );
  }
  if (growthPct != null && growthPct >= 25) {
    notes.push(
      `That's a big jump: every package would have to grow ${growthPct}% at once. It's more realistic to push two or three packages hard than to raise everything.`,
    );
  }
  const fresh = lines.filter((l) => avgOf(l.product_id) === 0 && l.target > 0);
  if (fresh.length) {
    notes.push(
      `${fresh.map((l) => name(l.product_id)).join(", ")} had no sales in the last 3 months, so the target is kept as it was. Treat it as a guess.`,
    );
  }

  // Renewals and groups.
  const pkgIds = lines.filter((l) => l.line_kind === "package").map((l) => l.product_id);
  const lastHist = history[history.length - 1];
  const lastPkgSales = lastHist ? pkgIds.reduce((s, id) => s + (lastHist.sold.get(id) ?? 0), 0) : 0;
  const lastGroupSales = groups.reduce((s, g) => s + (lastSizes?.[g.group_key]?.counted ?? 0), 0);
  const renewalsLast = Math.max(0, lastPkgSales - lastGroupSales);
  const pkgTarget = pkgIds.reduce((s, id) => s + (recLines.get(id) ?? 0), 0);

  const groupRows = groups.map((g) => {
    const l = lastSizes?.[g.group_key];
    const t = thisSizes?.[g.group_key];
    const lastRate = l && l.people > 0 ? l.counted / l.people : null;
    const people = EVENT_GROUPS.has(g.group_key)
      ? Math.max(l?.people ?? 0, t?.people ?? 0)
      : (t?.people ?? 0);
    return { key: g.group_key, people, lastRate, expected: (lastRate ?? 0) * people, rec: 0 };
  });
  const need = Math.max(0, pkgTarget - renewalsLast);
  const expectedSum = groupRows.reduce((s, r) => s + r.expected, 0);
  for (const r of groupRows) {
    r.rec = Math.round(
      expectedSum > 0 ? (need * r.expected) / expectedSum : need / Math.max(1, groupRows.length),
    );
    r.rec = Math.min(r.rec, r.people);
  }
  const recGroups = new Map(groupRows.map((r) => [r.key, r.rec]));

  if (lastHist) {
    notes.push(
      `Last month ${lastPkgSales} packages sold: about ${lastGroupSales} from the five groups and ${renewalsLast} from current members renewing. If renewals hold, the groups need to bring in ${need} of the ${pkgTarget}.`,
    );
  }
  const expectedRounded = Math.round(expectedSum);
  if (expectedSum > 0 && expectedRounded + renewalsLast < pkgTarget) {
    notes.push(
      `At last month's buying rates the groups bring in about ${expectedRounded}, so you're about ${pkgTarget - renewalsLast - expectedRounded} short. The team will need to contact more people or convert more of them.`,
    );
  }
  const biggest = [...groupRows].sort((a, b) => b.people - a.people)[0];
  const label = (k: string) => groups.find((g) => g.group_key === k)?.label ?? k;
  if (biggest && biggest.people > 0) {
    notes.push(
      `Your biggest pool is ${label(biggest.key)} (${biggest.people} people${biggest.lastRate != null ? `, ${Math.round(biggest.lastRate * 100)}% bought last month` : ""}).`,
    );
  }
  for (const r of groupRows) {
    if (r.people > 0 && r.rec >= r.people * 0.5) {
      notes.push(`${label(r.key)} only has about ${r.people} people, so keep its target small.`);
    }
  }
  return {
    monthRevenue,
    avgRevenue,
    growthPct,
    mix,
    recLines,
    recBringsIn,
    renewalsLast,
    recGroups,
    groupRows,
    notes,
  };
}
