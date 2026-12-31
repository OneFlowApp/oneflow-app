import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { Flame, Users } from "lucide-react";
import { PageHeader } from "@/components/admin/PageHeader";
import { Skeleton } from "@/components/ui/skeleton";
import { supabase } from "@/lib/supabase";
import { supabaseErrorMessage } from "@/lib/supabaseErrors";
import { civilAddDaysYmd, todayDateKey } from "@/lib/timezone";
import {
  loadSales,
  mondayOf,
  monthInfo,
  monthKeyOf,
  monthLabel,
  perDay,
  tally,
  TZ,
  weeklyTarget,
  type CountedSale,
  type DeskSingle,
  type TargetGroup,
  type TargetLine,
} from "@/lib/salesTargets";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/admin/sales")({
  head: () => ({ meta: [{ title: "Sales target — One Flow Admin" }] }),
  component: SalesTargetPage,
});

type Loaded = {
  lines: TargetLine[];
  groups: (TargetGroup & { ownerName: string | null })[];
  names: Map<string, string>;
  aliases: Map<string, string>;
  data: { sales: CountedSale[]; deskSingles: DeskSingle[] };
};

function SalesTargetPage() {
  const today = todayDateKey(TZ);
  const month = monthKeyOf(today);
  const info = monthInfo(month);
  const [view, setView] = useState<"week" | "month">("week");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notPublished, setNotPublished] = useState(false);
  const [state, setState] = useState<Loaded | null>(null);

  const weekStart = mondayOf(today);
  const weekEnd = civilAddDaysYmd(weekStart, 6);

  useEffect(() => {
    let alive = true;
    void (async () => {
      setLoading(true);
      setError(null);
      const first = info.first;
      const { data: m, error: mErr } = await supabase
        .from("sales_target_months")
        .select("status")
        .eq("month", first)
        .eq("status", "published")
        .maybeSingle();
      if (!alive) return;
      if (mErr) {
        setError(supabaseErrorMessage(mErr, "Could not load targets"));
        setLoading(false);
        return;
      }
      if (!m) {
        setNotPublished(true);
        setLoading(false);
        return;
      }
      const [pRes, gRes, aRes] = await Promise.all([
        supabase
          .from("sales_target_packages")
          .select("product_id, target, line_kind, drop_in_room, push_first, sort")
          .eq("month", first)
          .order("sort"),
        supabase
          .from("sales_target_groups")
          .select("group_key, label, target, owner_id, sort")
          .eq("month", first)
          .order("sort"),
        supabase.from("sales_target_product_aliases").select("alias_product_id, product_id"),
      ]);
      const err = pRes.error ?? gRes.error ?? aRes.error;
      if (err) {
        if (alive) {
          setError(supabaseErrorMessage(err, "Could not load targets"));
          setLoading(false);
        }
        return;
      }
      const lines = (pRes.data ?? []) as TargetLine[];
      const groupsRaw = (gRes.data ?? []) as TargetGroup[];
      const ownerIds = groupsRaw.map((g) => g.owner_id).filter((x): x is string => Boolean(x));
      const [prodRes, ownersRes] = await Promise.all([
        lines.length
          ? supabase
              .from("products")
              .select("id, name")
              .in(
                "id",
                lines.map((l) => l.product_id),
              )
          : Promise.resolve({ data: [], error: null }),
        ownerIds.length
          ? supabase.from("profiles").select("id, first_name, last_name").in("id", ownerIds)
          : Promise.resolve({ data: [], error: null }),
      ]);
      const owners = new Map(
        (
          (ownersRes.data ?? []) as {
            id: string;
            first_name: string | null;
            last_name: string | null;
          }[]
        ).map((p) => [p.id, [p.first_name, p.last_name].filter(Boolean).join(" ").trim()]),
      );
      // Sales from whichever is earlier, the 1st of the month or this week's Monday, up to today.
      const from = weekStart < info.first ? weekStart : info.first;
      const data = await loadSales(from, today);
      if (!alive) return;
      if (data.error) {
        setError(data.error);
        setLoading(false);
        return;
      }
      setState({
        lines,
        groups: groupsRaw.map((g) => ({
          ...g,
          ownerName: g.owner_id ? (owners.get(g.owner_id) ?? null) : null,
        })),
        names: new Map(
          ((prodRes.data ?? []) as { id: string; name: string }[]).map((p) => [p.id, p.name]),
        ),
        aliases: new Map(
          ((aRes.data ?? []) as { alias_product_id: string; product_id: string }[]).map((a) => [
            a.alias_product_id,
            a.product_id,
          ]),
        ),
        data,
      });
      setLoading(false);
    })();
    return () => {
      alive = false;
    };
  }, [info.first, today, weekStart]);

  const calc = useMemo(() => {
    if (!state) return null;
    const { lines, aliases, data } = state;
    const yesterday = civilAddDaysYmd(today, -1);
    const daysLeft = Number(info.last.slice(8)) - Number(today.slice(8)) + 1;
    const dayOfMonth = Number(today.slice(8));
    const beforeToday = tally(lines, aliases, data, info.first, yesterday);
    const todayT = tally(lines, aliases, data, today, today);
    const monthT = tally(lines, aliases, data, info.first, today);
    const weekT = tally(lines, aliases, data, weekStart, today);
    const packages = lines.filter((l) => l.line_kind === "package");
    const dropIns = lines.filter((l) => l.line_kind === "drop_in");
    const sum = (ls: TargetLine[], m: Map<string, number>) =>
      ls.reduce((s, l) => s + (m.get(l.product_id) ?? 0), 0);
    const sumT = (ls: TargetLine[]) => ls.reduce((s, l) => s + l.target, 0);

    const pkgTarget = sumT(packages);
    const dropTarget = sumT(dropIns);
    const sellToday = {
      // Totals from the month totals, not by adding the rounded package numbers.
      packagesTotal: perDay(pkgTarget, sum(packages, beforeToday.byProduct), daysLeft),
      packagesSoldToday: sum(packages, todayT.byProduct),
      dropIns: perDay(dropTarget, sum(dropIns, beforeToday.byProduct), daysLeft),
      dropInsSoldToday: sum(dropIns, todayT.byProduct),
      perPackage: packages.map((l) => ({
        id: l.product_id,
        need: perDay(l.target, beforeToday.byProduct.get(l.product_id) ?? 0, daysLeft),
        soldToday: todayT.byProduct.get(l.product_id) ?? 0,
      })),
    };

    const candidates = packages.filter((l) => l.push_first);
    const push = candidates
      .map((l) => ({
        id: l.product_id,
        left: Math.max(0, l.target - (monthT.byProduct.get(l.product_id) ?? 0)),
      }))
      .sort((a, b) => b.left - a.left)[0];

    // Progress: month uses days so far; week uses days so far this week (Mon–Sun).
    const weekDayIndex =
      Math.round(
        (Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 1, +today.slice(8)) -
          Date.UTC(+weekStart.slice(0, 4), +weekStart.slice(5, 7) - 1, +weekStart.slice(8))) /
          86400000,
      ) + 1;
    const row = (target: number, sold: number) => {
      const t = view === "week" ? weeklyTarget(target, info.days) : target;
      const share = view === "week" ? weekDayIndex / 7 : dayOfMonth / info.days;
      return { target: t, sold, onTrack: sold >= Math.floor(t * share) };
    };
    const soldMap = view === "week" ? weekT : monthT;
    const progress = packages.map((l) => ({
      id: l.product_id,
      ...row(l.target, soldMap.byProduct.get(l.product_id) ?? 0),
    }));
    const pkgRow = row(pkgTarget, sum(packages, soldMap.byProduct));
    // Weekly totals: round the month total once (not the sum of rounded lines).
    const dropRow = row(dropTarget, sum(dropIns, soldMap.byProduct));

    return { sellToday, push, progress, pkgRow, dropRow, other: soldMap.other };
  }, [state, today, info, weekStart, view]);

  const name = (id: string) => state?.names.get(id) ?? "Package";

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Sales target" description={monthLabel(month)} />

      {error ? (
        <p className="rounded-2xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">
          {error}
        </p>
      ) : loading ? (
        <div className="space-y-4">
          <Skeleton className="h-56 w-full rounded-2xl" />
          <Skeleton className="h-24 w-full rounded-2xl" />
          <Skeleton className="h-72 w-full rounded-2xl" />
        </div>
      ) : notPublished || !calc || !state ? (
        <p className="rounded-2xl border border-border bg-card p-8 text-center text-base text-muted-foreground">
          Targets for this month haven&apos;t been published yet.
        </p>
      ) : (
        <div className="space-y-4">
          {/* 1. Sell today */}
          <section className="rounded-2xl border border-[#c5d4b8] bg-[#f4f7f0] p-5">
            <p className="text-xs font-semibold uppercase tracking-wide text-[#3d4f36]">
              Sell today
            </p>
            <div className="mt-1 flex items-baseline gap-3">
              <span className="font-display text-6xl font-bold leading-none tabular-nums text-[#2f3d29]">
                {calc.sellToday.packagesTotal}
              </span>
              <span className="text-sm text-[#3d4f36]">
                packages · {calc.sellToday.packagesSoldToday} sold so far
              </span>
            </div>
            <ul className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
              {calc.sellToday.perPackage.map((p) => (
                <li key={p.id} className="rounded-xl bg-white/80 px-3 py-2">
                  <p className="truncate text-xs text-muted-foreground">{name(p.id)}</p>
                  <p className="font-display text-2xl font-bold tabular-nums">
                    {p.need}
                    <span className="ml-1.5 text-xs font-medium text-[#3d4f36]">
                      {p.soldToday} sold
                    </span>
                  </p>
                </li>
              ))}
              <li className="rounded-xl bg-white/80 px-3 py-2">
                <p className="truncate text-xs text-muted-foreground">Drop ins</p>
                <p className="font-display text-2xl font-bold tabular-nums">
                  {calc.sellToday.dropIns}
                  <span className="ml-1.5 text-xs font-medium text-[#3d4f36]">
                    {calc.sellToday.dropInsSoldToday} sold
                  </span>
                </p>
              </li>
            </ul>
          </section>

          {/* 2. Push first */}
          {calc.push ? (
            <section className="flex items-center gap-4 rounded-2xl border border-orange-200 bg-orange-50 p-4">
              <Flame className="h-8 w-8 shrink-0 text-orange-600" aria-hidden />
              <div className="min-w-0">
                <p className="text-xs font-semibold uppercase tracking-wide text-orange-800">
                  Push first
                </p>
                <p className="truncate font-display text-xl font-bold">{name(calc.push.id)}</p>
                <p className="text-sm text-orange-900">{calc.push.left} left to sell this month</p>
              </div>
            </section>
          ) : null}

          {/* 3. Progress */}
          <section className="rounded-2xl border border-border bg-card p-4">
            <div className="mb-3 inline-flex rounded-full bg-muted p-1">
              {(["week", "month"] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setView(v)}
                  className={cn(
                    "rounded-full px-4 py-1.5 text-sm font-semibold",
                    view === v ? "bg-card text-foreground shadow-sm" : "text-muted-foreground",
                  )}
                  aria-pressed={view === v}
                >
                  {v === "week" ? "This week" : "This month"}
                </button>
              ))}
            </div>
            <ul className="space-y-3">
              {calc.progress.map((p) => (
                <ProgressRow
                  key={p.id}
                  label={name(p.id)}
                  sold={p.sold}
                  target={p.target}
                  onTrack={p.onTrack}
                />
              ))}
              <li className="border-t border-border pt-3">
                <ProgressRow
                  label="Packages total"
                  sold={calc.pkgRow.sold}
                  target={calc.pkgRow.target}
                  onTrack={calc.pkgRow.onTrack}
                  bold
                />
              </li>
              <li>
                <ProgressRow
                  label="Drop ins"
                  sold={calc.dropRow.sold}
                  target={calc.dropRow.target}
                  onTrack={calc.dropRow.onTrack}
                  bold
                />
              </li>
              {calc.other > 0 ? (
                <li className="flex items-center justify-between text-sm text-muted-foreground">
                  <span>Other packages sold</span>
                  <span className="font-semibold tabular-nums text-foreground">{calc.other}</span>
                </li>
              ) : null}
            </ul>
          </section>

          {/* 5. Who to contact */}
          <section className="rounded-2xl border border-border bg-card p-4">
            <h2 className="mb-2 flex items-center gap-2 font-display text-base font-semibold">
              <Users className="h-4 w-4" aria-hidden /> Who to contact
            </h2>
            <p className="-mt-1 mb-2 text-xs text-muted-foreground">
              Sales to get from each group, and who&apos;s contacting them.
            </p>
            {state.groups.length === 0 ? (
              <p className="text-sm text-muted-foreground">No groups set for this month.</p>
            ) : (
              <ul className="divide-y divide-border">
                {state.groups.map((g) => (
                  <li key={g.group_key} className="flex items-center justify-between gap-3 py-2">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{g.label}</p>
                      <p className="truncate text-xs text-muted-foreground">
                        {g.ownerName ?? "No owner yet"}
                      </p>
                    </div>
                    <span className="font-display text-2xl font-bold tabular-nums">{g.target}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

function ProgressRow({
  label,
  sold,
  target,
  onTrack,
  bold,
}: {
  label: string;
  sold: number;
  target: number;
  onTrack: boolean;
  bold?: boolean;
}) {
  const pct = target > 0 ? Math.min(100, Math.round((sold / target) * 100)) : sold > 0 ? 100 : 0;
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <span className={cn("truncate text-sm", bold ? "font-bold" : "font-medium")}>{label}</span>
        <span className="flex shrink-0 items-baseline gap-2">
          <span className="font-display text-lg font-bold tabular-nums">
            {sold}
            <span className="text-sm font-medium text-muted-foreground"> / {target}</span>
          </span>
          <span
            className={cn(
              "rounded-full px-2 py-0.5 text-[10px] font-bold uppercase",
              onTrack ? "bg-[#e8efe3] text-[#3d4f36]" : "bg-orange-100 text-orange-800",
            )}
          >
            {onTrack ? "On track" : "Behind"}
          </span>
        </span>
      </div>
      <div className="mt-1 h-2 overflow-hidden rounded-full bg-muted">
        <div
          className={cn("h-full rounded-full", onTrack ? "bg-[#7d9268]" : "bg-orange-400")}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}
