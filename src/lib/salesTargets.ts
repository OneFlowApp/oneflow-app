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

/** Who is in each contact group (shown under the group name). */
export const GROUP_HELP: Record<string, string> = {
  drop_in_clients: "Bought a drop in in the 60 days before the 1st, no package on the 1st",
  never_came: "Signed up before the 1st, never booked a class",
  stopped_coming: "No visit in the 30 days before the 1st, no package on the 1st",
  new_signups: "Signed up this month",
  members_friends: "Invited to a class by a member this month, no package",
};

/** What to say when contacting someone in the group. */
export const GROUP_SCRIPT: Record<string, string> = {
  drop_in_clients:
    "Say: you've been coming in a lot. A package works out cheaper than drop ins. Shall I set one up for you?",
  never_came: "Say: we'd love to see you for your first class. Which day suits you this week?",
  stopped_coming: "Say: we've missed you. Which class can I book you into this week?",
  new_signups: "Say: welcome to One Flow! Which class can I book you into this week?",
  members_friends:
    "Say: your friend loves their classes here. Want to join them for one this week?",
};

/** A sale counts for a group when they were marked Contacted and bought within this many days. */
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
  counts: boolean;
};

export type GroupSummary = Record<string, { people: number; counted: number }>;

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
