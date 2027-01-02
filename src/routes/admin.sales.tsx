import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Lock } from "lucide-react";
import { PageHeader } from "@/components/admin/PageHeader";
import { SalesGroupSheet } from "@/components/admin/SalesGroupSheet";
import { useAuth } from "@/contexts/auth";
import { canOpenAdminPage } from "@/lib/roleAccess";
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
  tally,
  TZ,
  weeklyTarget,
  type CountedSale,
  type DeskSingle,
  type GroupSummary,
  HOW_SALES_COUNT,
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
  const [summary, setSummary] = useState<GroupSummary | null>(null);
  const [showHow, setShowHow] = useState(false);
  const [openGroup, setOpenGroup] = useState<{ group_key: string; label: string } | null>(null);
  const { profile } = useAuth();
  const canSetTargets = canOpenAdminPage(profile, "/admin/targets");

  const loadSummary = useCallback(async () => {
    const { data } = await supabase.rpc("sales_target_group_summary", { p_month: info.first });
    setSummary((data ?? null) as GroupSummary | null);
  }, [info.first]);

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
      void loadSummary();
      setLoading(false);
    })();
    return () => {
      alive = false;
    };
  }, [info.first, today, weekStart, loadSummary]);

  const calc = useMemo(() => {
    if (!state) return null;
    const { lines, aliases, data } = state;
    const soldT =
      view === "week"
        ? tally(lines, aliases, data, weekStart, today)
        : tally(lines, aliases, data, info.first, today);
    const tgt = (t: number) => (view === "week" ? weeklyTarget(t, info.days) : t);
    const packages = lines.filter((l) => l.line_kind === "package");
    const dropIns = lines.filter((l) => l.line_kind === "drop_in");
    const sold = (ls: TargetLine[]) =>
      ls.reduce((s, l) => s + (soldT.byProduct.get(l.product_id) ?? 0), 0);
    const monthTotal = (ls: TargetLine[]) => ls.reduce((s, l) => s + l.target, 0);

    const rows = packages.map((l) => ({
      id: l.product_id,
      sold: soldT.byProduct.get(l.product_id) ?? 0,
      target: tgt(l.target),
    }));
    // Totals: round the month total once, not the sum of the rounded lines.
    const pkg = { sold: sold(packages), target: tgt(monthTotal(packages)) };
    const drop = { sold: sold(dropIns), target: tgt(monthTotal(dropIns)) };

    // Push today: the push-first package with the most left to sell in this period.
    const push = rows
      .filter((r) => packages.find((l) => l.product_id === r.id)?.push_first)
      .map((r) => ({ id: r.id, left: Math.max(0, r.target - r.sold) }))
      .sort((a, b) => b.left - a.left)[0];

    return { rows, pkg, drop, push, other: soldT.other };
  }, [state, today, info, weekStart, view]);

  const name = (id: string) => state?.names.get(id) ?? "Package";
  const period = view === "week" ? "this week" : "this month";

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader
        title="Sales target"
        description={monthLabel(month)}
        actions={
          <>
            {(["week", "month"] as const).map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => setView(v)}
                aria-pressed={view === v}
                className={cn(
                  "rounded-lg border px-3 py-1.5 text-sm font-semibold",
                  view === v
                    ? "border-foreground/40 bg-card text-foreground"
                    : "border-border text-muted-foreground hover:text-foreground",
                )}
              >
                {v === "week" ? "This week" : "This month"}
              </button>
            ))}
            {canSetTargets ? (
              <Link
                to="/admin/targets"
                className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-sm font-semibold text-muted-foreground hover:text-foreground"
              >
                <Lock className="h-3.5 w-3.5" aria-hidden /> Set targets
              </Link>
            ) : null}
          </>
        }
      />

      {error ? (
        <p className="rounded-2xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">
          {error}
        </p>
      ) : loading ? (
        <div className="grid gap-4 md:grid-cols-2">
          <Skeleton className="h-32 w-full rounded-2xl" />
          <Skeleton className="h-32 w-full rounded-2xl" />
          <Skeleton className="h-80 w-full rounded-2xl" />
          <Skeleton className="h-80 w-full rounded-2xl" />
        </div>
      ) : notPublished || !calc || !state ? (
        <p className="rounded-2xl border border-border bg-card p-8 text-center text-base text-muted-foreground">
          Targets for this month haven&apos;t been published yet.
        </p>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {/* Packages sold */}
          <section className="rounded-2xl border border-border bg-card p-5">
            <p className="text-sm text-muted-foreground">Packages sold {period}</p>
            <p className="mt-1 font-display text-4xl font-bold tabular-nums">
              {calc.pkg.sold}
              <span className="ml-1.5 text-lg font-medium text-muted-foreground">
                of {calc.pkg.target}
              </span>
            </p>
            <Bar sold={calc.pkg.sold} target={calc.pkg.target} className="mt-3" />
          </section>

          {/* Push today */}
          <section className="rounded-2xl border-2 border-[#a3b693] bg-card p-5">
            <p className="text-sm text-muted-foreground">Push today</p>
            {calc.push ? (
              <>
                <p className="mt-1 truncate font-display text-2xl font-bold">
                  {name(calc.push.id)}
                </p>
                <p className="text-sm">
                  {calc.push.left === 0
                    ? `Target hit ${period}`
                    : `${calc.push.left} to go ${period}`}
                </p>
              </>
            ) : (
              <p className="mt-1 text-sm text-muted-foreground">No push package set.</p>
            )}
          </section>

          {/* What to sell */}
          <section className="rounded-2xl border border-border bg-card p-5">
            <h2 className="mb-3 font-display text-base font-semibold">What to sell</h2>
            <ul className="space-y-3">
              {calc.rows.map((r) => (
                <li key={r.id}>
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="truncate text-sm font-medium">{name(r.id)}</span>
                    <span className="shrink-0 text-sm font-semibold tabular-nums">
                      {r.sold} / {r.target}
                    </span>
                  </div>
                  <Bar sold={r.sold} target={r.target} className="mt-1.5" />
                </li>
              ))}
              <li className="flex items-baseline justify-between gap-3 border-t border-border pt-3">
                <span className="text-sm font-medium">Drop ins</span>
                <span className="text-sm font-semibold tabular-nums">
                  {calc.drop.sold} / {calc.drop.target}
                </span>
              </li>
              {calc.other > 0 ? (
                <li className="flex items-baseline justify-between gap-3 text-sm text-muted-foreground">
                  <span>Other packages sold</span>
                  <span className="font-semibold tabular-nums text-foreground">{calc.other}</span>
                </li>
              ) : null}
            </ul>
          </section>

          {/* Who to contact */}
          <section className="rounded-2xl border border-border bg-card p-5">
            <h2 className="font-display text-base font-semibold">Who to contact</h2>
            <p className="mb-1 text-xs text-muted-foreground">
              Package sales from each group this month, online and by the team
            </p>
            {state.groups.length === 0 ? (
              <p className="text-sm text-muted-foreground">No groups set for this month.</p>
            ) : (
              <ul className="divide-y divide-border">
                {state.groups.map((g) => (
                  <li key={g.group_key}>
                    <button
                      type="button"
                      onClick={() => setOpenGroup({ group_key: g.group_key, label: g.label })}
                      className="flex w-full items-center justify-between gap-3 py-3 text-left"
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium">{g.label}</span>
                        <span className="block truncate text-xs text-muted-foreground">
                          Owner: {g.ownerName ?? "not set yet"}
                          {summary?.[g.group_key]?.online
                            ? ` · ${summary[g.group_key].online} online`
                            : ""}
                        </span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1 text-sm font-semibold tabular-nums">
                        {summary?.[g.group_key]?.counted ?? 0} / {g.target}
                        <ChevronRight className="h-4 w-4 text-muted-foreground" aria-hidden />
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}

      {state && !notPublished ? (
        <section className="mt-4 rounded-2xl border border-border bg-card px-5 py-3">
          <button
            type="button"
            onClick={() => setShowHow((v) => !v)}
            className="flex w-full items-center justify-between text-left text-sm font-semibold"
            aria-expanded={showHow}
          >
            How sales are counted
            <ChevronDown
              className={cn("h-4 w-4 transition-transform", showHow && "rotate-180")}
              aria-hidden
            />
          </button>
          {showHow ? (
            <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-sm text-muted-foreground">
              {HOW_SALES_COUNT.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ol>
          ) : null}
        </section>
      ) : null}

      <SalesGroupSheet
        month={info.first}
        group={openGroup}
        onClose={() => setOpenGroup(null)}
        onChanged={() => void loadSummary()}
      />
    </div>
  );
}

function Bar({ sold, target, className }: { sold: number; target: number; className?: string }) {
  const pct = target > 0 ? Math.min(100, Math.round((sold / target) * 100)) : sold > 0 ? 100 : 0;
  return (
    <div className={cn("h-2 overflow-hidden rounded-full bg-muted", className)}>
      <div className="h-full rounded-full bg-[#a3b693]" style={{ width: `${pct}%` }} />
    </div>
  );
}
