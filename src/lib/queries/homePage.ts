import { useQuery } from "@tanstack/react-query";
import { countChallengeStampedDaysForConfig } from "@/lib/mayChallengeCheckIn";
import {
  fetchMovementChallengeConfig,
  type MovementChallengeConfig,
} from "@/lib/movementChallenge";
import { fetchHomeEventCardConfig } from "@/lib/homeEventCard";
import { summarizeMemberCreditTypes, type MemberCreditRow } from "@/lib/memberCreditBalance";
import {
  isCafeCredit,
  hasActiveCafeCredits,
  type CafeCreditRow,
  sumCafeCreditsRemaining,
} from "@/lib/cafeCredits";
import { isMatTowelAccessCredit, type MatTowelAccessRow } from "@/lib/matTowelAccess";
import { fetchLiveSpotlights } from "@/lib/homeSpotlights";
import { supabase } from "@/lib/supabase";
import { queryClient } from "@/lib/queryClient";
import {
  classStartsAtInStudioWeek,
  studioWeekBounds,
  weeklyGoalFromProfile,
} from "@/lib/weeklyGoal";
import { fetchMemberBookings, type MemberBookingRow } from "./memberBookings";
import { fetchMemberBadges, type MemberBadgePreview } from "./memberBadges";
import { queryKeys } from "./queryKeys";

export type HomePageData = {
  firstName: string | null;
  creditRows: MemberCreditRow[];
  creditTypeBalances: ReturnType<typeof summarizeMemberCreditTypes>;
  cafeCreditTotal: number;
  cafeUnlimited: boolean;
  matTowelRows: MatTowelAccessRow[];
  completed: number;
  points: number;
  weeklyGoal: number;
  weeklyDone: number;
  challengeStamped: number;
  challengeConfig: MovementChallengeConfig | null;
  upcomingBookings: {
    id: string;
    name: string;
    startsAt: string;
    endsAt: string;
    location: string;
    guideName: string | null;
  }[];
  homeEventCard: Awaited<ReturnType<typeof fetchHomeEventCardConfig>> | null;
  badges: MemberBadgePreview[];
};

function oneClass<T>(v: T | T[] | null | undefined): T | null {
  if (v == null) return null;
  return Array.isArray(v) ? (v[0] ?? null) : v;
}

function upcomingFromMemberBookings(rows: MemberBookingRow[], nowMs: number, limit = 10) {
  const upcoming: HomePageData["upcomingBookings"] = [];
  for (const row of rows) {
    if (row.status !== "confirmed") continue;
    const cls = oneClass(row.classes);
    if (!cls?.starts_at || !cls.ends_at) continue;
    if (new Date(cls.ends_at).getTime() <= nowMs) continue;
    const gn = (cls.guide_name ?? "").trim();
    upcoming.push({
      id: row.id,
      name: (cls.name ?? "Class").trim() || "Class",
      startsAt: cls.starts_at,
      endsAt: cls.ends_at,
      location: (cls.location ?? "—").trim() || "—",
      guideName: gn.length > 0 ? gn : null,
    });
  }
  upcoming.sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime());
  return upcoming.slice(0, limit);
}

function weeklyDoneFromMemberBookings(rows: MemberBookingRow[]): number {
  const bounds = studioWeekBounds();
  let count = 0;
  for (const row of rows) {
    if (row.status !== "attended") continue;
    const startsAt = oneClass(row.classes)?.starts_at;
    if (startsAt && classStartsAtInStudioWeek(startsAt, bounds)) count += 1;
  }
  return count;
}

export async function fetchHomePageData(userId: string): Promise<HomePageData> {
  // Everything in one round: each trip to the database takes about 0.2s from Cape Town,
  // so waiting for one answer before asking the next adds up.
  const challengeQuery = fetchMovementChallengeConfig().then(async (config) => ({
    config,
    stamped: config.enabled ? await countChallengeStampedDaysForConfig(userId, config) : 0,
  }));

  const [
    memberBookings,
    { data: profile },
    { data: fetchedUserCredits },
    { config: movementChallenge, stamped: challengeStamped },
    eventCardConfig,
    badges,
  ] = await Promise.all([
    queryClient.fetchQuery({
      queryKey: queryKeys.memberBookings(userId),
      queryFn: () => fetchMemberBookings(userId),
      staleTime: 30_000,
    }),
    supabase
      .from("profiles")
      .select("first_name, weekly_goal, flow_points")
      .eq("id", userId)
      .maybeSingle(),
    supabase
      .from("user_credits")
      .select(
        "id, credits_remaining, is_unlimited, expires_at, product_name, category, mat_access, towel_access",
      )
      .eq("profile_id", userId),
    challengeQuery,
    fetchHomeEventCardConfig(),
    queryClient.fetchQuery({
      queryKey: queryKeys.memberBadges(userId),
      queryFn: () => fetchMemberBadges(userId),
      staleTime: 60_000,
    }),
  ]);

  const nowMs = Date.now();
  const creditRows = (fetchedUserCredits ?? []) as MemberCreditRow[];
  // The café and mat & towel lists come from the same pass rows: no need to fetch them twice more.
  const allCredits = (fetchedUserCredits ?? []) as unknown as (CafeCreditRow & MatTowelAccessRow)[];
  const cafeCredits: CafeCreditRow[] = allCredits.filter((r) => isCafeCredit(r));
  const matTowelAccess: MatTowelAccessRow[] = allCredits.filter((r) => isMatTowelAccessCredit(r));
  const cafeSum = sumCafeCreditsRemaining(cafeCredits);
  const cafeActive = hasActiveCafeCredits(cafeCredits);
  const fpRaw = (profile as { flow_points?: number | null } | null)?.flow_points;

  return {
    firstName: profile?.first_name?.trim() || null,
    creditRows,
    creditTypeBalances: summarizeMemberCreditTypes(creditRows),
    cafeUnlimited: cafeActive && cafeSum === -1,
    cafeCreditTotal: cafeActive && cafeSum > 0 ? cafeSum : 0,
    matTowelRows: matTowelAccess,
    completed: memberBookings.filter((b) => b.status === "attended").length,
    points: typeof fpRaw === "number" && Number.isFinite(fpRaw) ? Math.max(0, fpRaw) : 0,
    weeklyGoal: weeklyGoalFromProfile(
      (profile as { weekly_goal?: number | null } | null)?.weekly_goal,
    ),
    weeklyDone: weeklyDoneFromMemberBookings(memberBookings),
    challengeStamped,
    challengeConfig: movementChallenge,
    upcomingBookings: upcomingFromMemberBookings(memberBookings, nowMs),
    homeEventCard: eventCardConfig,
    badges,
  };
}

/** Start loading Home as soon as we know who's signed in, instead of after the profile loads. */
export function prefetchHomePage(userId: string) {
  void queryClient.prefetchQuery({
    queryKey: queryKeys.homePage(userId),
    queryFn: () => fetchHomePageData(userId),
    staleTime: 30_000,
  });
  void queryClient.prefetchQuery({
    queryKey: ["home-spotlights"],
    queryFn: fetchLiveSpotlights,
    staleTime: 60_000,
  });
}

export function useHomePage(userId: string | undefined) {
  return useQuery({
    queryKey: queryKeys.homePage(userId ?? ""),
    queryFn: () => fetchHomePageData(userId!),
    enabled: !!userId,
    staleTime: 30_000,
  });
}
