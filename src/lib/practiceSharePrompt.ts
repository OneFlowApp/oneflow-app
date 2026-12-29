import {
  fetchPendingClassReview,
  reviewDismissed,
  shouldOfferMemberPostClassPrompts,
} from "@/lib/classReviews";
import { supabase } from "@/lib/supabase";

const SHARE_DISMISS_KEY = "oneflow:practice-share-dismissed";
const SHARE_DONE_KEY = "oneflow:practice-share-done";

/** The pop-up shows on every Nth attended class. */
const SHARE_EVERY_N_CLASSES = 6;

/** Only prompt for classes that ended within this window. */
const PROMPT_WINDOW_MS = 48 * 60 * 60 * 1000;

export type PendingPracticeShare = {
  bookingId: string;
  className: string;
  guideName: string | null;
  startsAt: string;
  endsAt: string;
};

export function shareDismissedForSession(bookingId: string): boolean {
  try {
    const raw = localStorage.getItem(SHARE_DISMISS_KEY);
    if (!raw) return false;
    const ids = JSON.parse(raw) as string[];
    return ids.includes(bookingId);
  } catch {
    return false;
  }
}

export function dismissShareForSession(bookingId: string): void {
  try {
    const raw = localStorage.getItem(SHARE_DISMISS_KEY);
    const ids: string[] = raw ? (JSON.parse(raw) as string[]) : [];
    if (!ids.includes(bookingId)) ids.push(bookingId);
    localStorage.setItem(SHARE_DISMISS_KEY, JSON.stringify(ids.slice(-30)));
  } catch {
    /* ignore */
  }
}

export function markShareCompletedForSession(bookingId: string): void {
  dismissShareForSession(bookingId);
  try {
    const raw = localStorage.getItem(SHARE_DONE_KEY);
    const ids: string[] = raw ? (JSON.parse(raw) as string[]) : [];
    if (!ids.includes(bookingId)) ids.push(bookingId);
    localStorage.setItem(SHARE_DONE_KEY, JSON.stringify(ids.slice(-30)));
  } catch {
    /* ignore */
  }
}

/** Most recently ended attended booking eligible for a story-share prompt. */
export async function fetchPendingPracticeShare(
  profileId: string,
  profile?: { role: string | null; secondary_roles?: string[] | null } | null,
): Promise<PendingPracticeShare | null> {
  if (profile && !shouldOfferMemberPostClassPrompts(profile)) return null;

  const reviewStillPending = await fetchPendingClassReview(profileId);
  if (reviewStillPending && !reviewDismissed(reviewStillPending.bookingId)) {
    return null;
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const { data: bookings, error } = await supabase
    .from("bookings")
    .select(
      `
      id,
      checked_in_at,
      classes ( name, starts_at, ends_at, guide_name )
    `,
    )
    .eq("profile_id", profileId)
    .eq("status", "attended")
    .order("checked_in_at", { ascending: false, nullsFirst: false })
    .limit(20);

  if (error) {
    console.error("fetchPendingPracticeShare bookings", error);
    return null;
  }

  const candidates: PendingPracticeShare[] = [];

  for (const row of bookings ?? []) {
    const raw = row as Record<string, unknown>;
    const bookingId = String(raw.id);
    if (shareDismissedForSession(bookingId)) continue;

    const clsRaw = raw.classes;
    const cls = Array.isArray(clsRaw) ? clsRaw[0] : clsRaw;
    if (!cls || typeof cls !== "object") continue;
    const c = cls as Record<string, unknown>;
    const endsAt = String(c.ends_at ?? "");
    const startsAt = String(c.starts_at ?? "");
    if (!endsAt || endsAt > nowIso) continue;

    const endedMs = new Date(endsAt).getTime();
    if (Number.isNaN(endedMs) || nowMs - endedMs > PROMPT_WINDOW_MS) continue;

    candidates.push({
      bookingId,
      className: String(c.name ?? "Class"),
      guideName: typeof c.guide_name === "string" ? c.guide_name : null,
      startsAt,
      endsAt,
    });
  }

  if (candidates.length === 0) return null;

  // Pop up on every 6th class only (6th, 12th, 18th…). Sharing is always on Home and My bookings.
  const { count: attendedCount } = await supabase
    .from("bookings")
    .select("id", { count: "exact", head: true })
    .eq("profile_id", profileId)
    .eq("status", "attended");
  if (!attendedCount || attendedCount % SHARE_EVERY_N_CLASSES !== 0) return null;

  candidates.sort((a, b) => new Date(b.endsAt).getTime() - new Date(a.endsAt).getTime());

  const bookingIds = candidates.map((c) => c.bookingId);
  const { data: reviews, error: revErr } = await supabase
    .from("class_reviews")
    .select("booking_id")
    .in("booking_id", bookingIds);

  if (revErr) {
    console.error("fetchPendingPracticeShare reviews", revErr);
    return null;
  }

  const reviewed = new Set(
    (reviews ?? []).map((r) => String((r as { booking_id: string }).booking_id)),
  );

  for (const candidate of candidates) {
    const reviewPending =
      !reviewed.has(candidate.bookingId) && !reviewDismissed(candidate.bookingId);
    if (reviewPending) continue;
    return candidate;
  }

  return null;
}
