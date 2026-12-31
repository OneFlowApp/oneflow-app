import { isRecordedYocoPayment } from "@/lib/yocoDisplay";

/**
 * Shared sale-counting rules (Reports → Revenue and Admin → Sales target use the same ones):
 * 1. A sale is an online Yoco payment or a pass paid for at the Longkloof desk (manual_studio).
 *    Comps, staff and assigned passes, gift vouchers and anything paid at De Waterkant aren't sales.
 * 2. One payment is one sale, even when it creates several credit rows (The Seeker, add-ons).
 * 3. Online sales count on the day paid (purchased_at); desk sales on the day recorded (created_at).
 * 4. Amount: online = what Yoco took, else the list price; desk = the amount recorded.
 */

type ProductJoin = { price_zar: number | null } & Record<string, unknown>;

export type SaleCreditRow = {
  id: string;
  purchased_at: string | null;
  created_at: string | null;
  yoco_payment_id: string | null;
  profile_id: string | null;
  product_id: string | null;
  product_name: string | null;
  amount_paid_zar: number | null;
  products?: ProductJoin | ProductJoin[] | null;
};

function pickOne<T>(v: T | T[] | null | undefined): T | null {
  if (!v) return null;
  return Array.isArray(v) ? (v[0] ?? null) : v;
}

/** When a sale counts: online on the day paid, desk on the day recorded. */
export function saleTime(
  row: Pick<SaleCreditRow, "yoco_payment_id" | "purchased_at" | "created_at">,
): string | null {
  return isRecordedYocoPayment(row.yoco_payment_id) ? row.purchased_at : row.created_at;
}

/**
 * Credit rows (already fetched, not refunded) → one entry per sale inside the window, with `amount`.
 * Keeps the first row of each sale, so `product_id` / `products` are that sale's product.
 */
export function groupCreditSales<T extends SaleCreditRow>(
  rows: readonly T[],
  startUtcIso: string,
  endUtcIso: string,
): (T & { amount: number })[] {
  const out: (T & { amount: number })[] = [];
  const groups = new Map<string, T & { amount: number }>();
  const startMs = Date.parse(startUtcIso);
  const endMs = Date.parse(endUtcIso);
  for (const row of rows) {
    const yoco = row.yoco_payment_id ?? null;
    const online = isRecordedYocoPayment(yoco);
    // Longkloof money only: passes paid at De Waterkant are access here, not revenue.
    const desk = yoco === "manual_studio";
    if (!online && !desk) continue; // comp / assigned / paid at De Waterkant
    const when = online ? row.purchased_at : row.created_at;
    const whenMs = when ? Date.parse(when) : NaN;
    if (!(whenMs >= startMs && whenMs <= endMs)) continue;
    const paid = Number(row.amount_paid_zar ?? 0) || 0;
    const key = online
      ? `yoco|${yoco}`
      : [
          row.profile_id,
          row.product_id ?? row.product_name,
          yoco,
          String(row.created_at ?? "").slice(0, 16),
        ].join("|");
    const existing = groups.get(key);
    if (existing) {
      if (online) existing.amount = Math.max(existing.amount, paid);
      else existing.amount += paid;
      continue;
    }
    const list = Number(pickOne(row.products)?.price_zar ?? 0) || 0;
    groups.set(key, { ...row, amount: online ? paid || list : paid });
  }
  for (const g of groups.values()) {
    // Online with no recorded amount on any part: fall back to the list price.
    if (isRecordedYocoPayment(g.yoco_payment_id) && g.amount <= 0) {
      g.amount = Number(pickOne(g.products)?.price_zar ?? 0) || 0;
    }
    out.push(g);
  }
  return out;
}

/** Single classes paid at the Longkloof desk (walk-in / Mark as paid): the filters Reports uses. */
export const DESK_SINGLE_CLASS_FILTERS = {
  minAmountExclusive: 0,
  notPaidWhereLike: ["Pass loaded%", "%waterkant%"],
} as const;

/** Which drop-in a single class counts towards, from its room and class type. */
export function dropInRoomFor(
  classType: string | null | undefined,
  room: string | null | undefined,
): "mat" | "reformer" | "wellzone" {
  const t = `${classType ?? ""} ${room ?? ""}`.toLowerCase();
  if (/reformer/.test(t)) return "reformer";
  if (/wellzone|sauna/.test(t)) return "wellzone";
  return "mat";
}
