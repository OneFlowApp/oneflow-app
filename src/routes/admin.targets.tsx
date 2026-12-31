import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2, Send } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/admin/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useAuth } from "@/contexts/auth";
import { cn } from "@/lib/utils";
import { supabase } from "@/lib/supabase";
import { supabaseErrorMessage } from "@/lib/supabaseErrors";
import { todayDateKey } from "@/lib/timezone";
import {
  addMonths,
  loadSales,
  monthInfo,
  monthKeyOf,
  monthLabel,
  tally,
  TZ,
  type TargetGroup,
  type TargetLine,
} from "@/lib/salesTargets";

export const Route = createFileRoute("/admin/targets")({
  head: () => ({ meta: [{ title: "Set targets — One Flow Admin" }] }),
  component: SetTargetsPage,
});

type Product = { id: string; name: string; price_zar: number | null };
type Staff = { id: string; name: string };

const STAFF_ROLES = ["director", "management", "marketing", "front_desk", "boh"];
const NO_OWNER = "__none__";

const GROUP_SIZE_LABEL: Record<string, string> = {
  drop_in_clients: "Bought a drop in in the last 60 days, no package now",
  never_came: "Signed up, never booked, now",
  stopped_coming: "No visit in 30+ days and no pass, now",
  new_signups: "Signed up last month",
  members_friends: "Invited by a member last month, no package now",
};

function shortMonth(monthKey: string) {
  const [y, m] = monthKey.split("-").map(Number);
  return new Intl.DateTimeFormat("en-GB", { month: "short", timeZone: "UTC" }).format(
    new Date(Date.UTC(y, m - 1, 1)),
  );
}

/** "+38%" / "−10%" / "new" compared with last month's sales. */
function changeLabel(target: number, lastMonth: number) {
  if (lastMonth <= 0) return target > 0 ? "new" : "—";
  const pct = Math.round(((target - lastMonth) / lastMonth) * 100);
  return pct === 0 ? "same" : `${pct > 0 ? "+" : "−"}${Math.abs(pct)}%`;
}

function formatRand(n: number) {
  return `R${Math.round(n).toLocaleString("en-ZA").replace(/,/g, " ")}`;
}

function SetTargetsPage() {
  const { user } = useAuth();
  const thisMonth = monthKeyOf(todayDateKey(TZ));
  const [month, setMonth] = useState(addMonths(thisMonth, 0));
  const [knownMonths, setKnownMonths] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ status: string; published_at: string | null } | null>(
    null,
  );
  const [isNew, setIsNew] = useState(false);
  const [goal, setGoal] = useState("");
  const [lines, setLines] = useState<TargetLine[]>([]);
  const [groups, setGroups] = useState<TargetGroup[]>([]);
  const [products, setProducts] = useState<Map<string, Product>>(new Map());
  const [staff, setStaff] = useState<Staff[]>([]);
  // Sold in each of the last three months (oldest first), for the data columns.
  const [history, setHistory] = useState<{ month: string; sold: Map<string, number> }[]>([]);
  const [groupSizes, setGroupSizes] = useState<Record<string, number> | null>(null);
  const [dirty, setDirty] = useState(false);

  // Months already in the database, so the picker can offer them.
  useEffect(() => {
    void supabase
      .from("sales_target_months")
      .select("month")
      .order("month")
      .then(({ data }) => {
        const keys = ((data ?? []) as { month: string }[]).map((r) => r.month.slice(0, 7));
        setKnownMonths(keys);
        // Open the earliest month that's not in the past (e.g. the January draft).
        const upcoming = keys.find((k) => k >= thisMonth);
        if (upcoming) setMonth(upcoming);
      });
    void supabase
      .from("profiles")
      .select("id, first_name, last_name")
      // Main role or an extra role (e.g. a guide who is also a manager).
      .or(`role.in.(${STAFF_ROLES.join(",")}),secondary_roles.ov.{${STAFF_ROLES.join(",")}}`)
      .order("first_name")
      .then(({ data }) =>
        setStaff(
          (
            (data ?? []) as { id: string; first_name: string | null; last_name: string | null }[]
          ).map((p) => ({
            id: p.id,
            name: [p.first_name, p.last_name].filter(Boolean).join(" ").trim() || "Staff",
          })),
        ),
      );
  }, [thisMonth]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    setDirty(false);
    const first = `${month}-01`;
    const [mRes, gRes, pRes, grRes] = await Promise.all([
      supabase
        .from("sales_target_months")
        .select("status, published_at")
        .eq("month", first)
        .maybeSingle(),
      supabase.from("sales_target_goals").select("goal_zar").eq("month", first).maybeSingle(),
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
    ]);
    const err = mRes.error ?? gRes.error ?? pRes.error ?? grRes.error;
    if (err) {
      setError(supabaseErrorMessage(err, "Could not load targets"));
      setLoading(false);
      return;
    }
    let nextLines = (pRes.data ?? []) as TargetLine[];
    let nextGroups = (grRes.data ?? []) as TargetGroup[];
    let nextGoal = gRes.data ? String(gRes.data.goal_zar ?? "") : "";
    const exists = Boolean(mRes.data);
    if (!exists) {
      // New month: start the draft from the most recent earlier month's targets.
      const { data: prev } = await supabase
        .from("sales_target_months")
        .select("month")
        .lt("month", first)
        .order("month", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (prev?.month) {
        const [pp, pg, pgoal] = await Promise.all([
          supabase
            .from("sales_target_packages")
            .select("product_id, target, line_kind, drop_in_room, push_first, sort")
            .eq("month", prev.month)
            .order("sort"),
          supabase
            .from("sales_target_groups")
            .select("group_key, label, target, owner_id, sort")
            .eq("month", prev.month)
            .order("sort"),
          supabase
            .from("sales_target_goals")
            .select("goal_zar")
            .eq("month", prev.month)
            .maybeSingle(),
        ]);
        nextLines = (pp.data ?? []) as TargetLine[];
        nextGroups = (pg.data ?? []) as TargetGroup[];
        nextGoal = pgoal.data ? String(pgoal.data.goal_zar ?? "") : "";
      }
    }
    setIsNew(!exists);
    setStatus(mRes.data ? (mRes.data as { status: string; published_at: string | null }) : null);
    setLines(nextLines);
    setGroups(nextGroups);
    setGoal(nextGoal);

    const ids = nextLines.map((l) => l.product_id);
    const [prodRes, aliasRes] = await Promise.all([
      ids.length
        ? supabase.from("products").select("id, name, price_zar").in("id", ids)
        : Promise.resolve({ data: [], error: null }),
      supabase.from("sales_target_product_aliases").select("alias_product_id, product_id"),
    ]);
    setProducts(new Map(((prodRes.data ?? []) as Product[]).map((p) => [p.id, p])));

    // Sold in each of the last three months, by the same rules as Reports.
    const months = [addMonths(month, -3), addMonths(month, -2), addMonths(month, -1)];
    const data = await loadSales(monthInfo(months[0]).first, monthInfo(months[2]).last);
    const aliases = new Map(
      ((aliasRes.data ?? []) as { alias_product_id: string; product_id: string }[]).map((a) => [
        a.alias_product_id,
        a.product_id,
      ]),
    );
    setHistory(
      months.map((mk) => {
        const mi = monthInfo(mk);
        return { month: mk, sold: tally(nextLines, aliases, data, mi.first, mi.last).byProduct };
      }),
    );
    // How many people are in each contact group right now.
    const sizes = await supabase.rpc("sales_target_group_sizes");
    setGroupSizes(sizes.error ? null : (sizes.data as Record<string, number>));
    setLoading(false);
  }, [month]);

  useEffect(() => {
    void load();
  }, [load]);

  const bringsIn = useMemo(
    () =>
      lines.reduce(
        (sum, l) => sum + l.target * (Number(products.get(l.product_id)?.price_zar ?? 0) || 0),
        0,
      ),
    [lines, products],
  );

  const avgOf = (productId: string) => {
    if (history.length === 0) return 0;
    const total = history.reduce((sum, h) => sum + (h.sold.get(productId) ?? 0), 0);
    return Math.round(total / history.length);
  };

  const packageTarget = useMemo(
    () => lines.filter((l) => l.line_kind === "package").reduce((sum, l) => sum + l.target, 0),
    [lines],
  );
  const groupsTotal = useMemo(() => groups.reduce((sum, g) => sum + g.target, 0), [groups]);

  const monthOptions = useMemo(() => {
    const set = new Set<string>([
      ...knownMonths,
      thisMonth,
      addMonths(thisMonth, 1),
      addMonths(thisMonth, 2),
    ]);
    return [...set].sort();
  }, [knownMonths, thisMonth]);

  const publish = async () => {
    const goalZar = Number(goal.replace(/\s/g, "").replace(",", "."));
    if (!Number.isFinite(goalZar) || goalZar < 0) {
      toast.error("Enter the rand goal");
      return;
    }
    setSaving(true);
    const first = `${month}-01`;
    try {
      const m = await supabase.from("sales_target_months").upsert(
        {
          month: first,
          status: "published",
          published_by: user?.id ?? null,
          published_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
        { onConflict: "month" },
      );
      if (m.error) throw m.error;
      const g = await supabase
        .from("sales_target_goals")
        .upsert({ month: first, goal_zar: goalZar }, { onConflict: "month" });
      if (g.error) throw g.error;
      if (lines.length) {
        const p = await supabase.from("sales_target_packages").upsert(
          lines.map((l) => ({ ...l, month: first })),
          { onConflict: "month,product_id" },
        );
        if (p.error) throw p.error;
      }
      if (groups.length) {
        const gr = await supabase.from("sales_target_groups").upsert(
          groups.map((x) => ({ ...x, month: first })),
          { onConflict: "month,group_key" },
        );
        if (gr.error) throw gr.error;
      }
      toast.success(`${monthLabel(month)} targets published to the team`);
      setKnownMonths((k) => (k.includes(month) ? k : [...k, month]));
      await load();
    } catch (e) {
      toast.error(supabaseErrorMessage(e, "Could not publish"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title="Set targets"
        description="Directors only. The team sees package numbers, never rand. Sold = online and Longkloof desk sales, as in Reports."
      />

      {/* 1. Month and rand goal */}
      <section className="mb-4 grid gap-3 rounded-2xl border border-border bg-card p-4 sm:grid-cols-2">
        <div className="grid gap-1">
          <label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Month
          </label>
          <Select value={month} onValueChange={setMonth}>
            <SelectTrigger className="h-11">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {monthOptions.map((k) => (
                <SelectItem key={k} value={k}>
                  {monthLabel(k)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">
            {isNew
              ? "New month: started from last month's targets"
              : status?.status === "published"
                ? `Published${status.published_at ? ` ${new Date(status.published_at).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}` : ""}`
                : "Draft, not published yet"}
          </p>
        </div>
        <div className="grid gap-1">
          <label
            htmlFor="goal"
            className="text-xs font-semibold uppercase tracking-wide text-muted-foreground"
          >
            Rand goal
          </label>
          <Input
            id="goal"
            inputMode="numeric"
            value={goal}
            onChange={(e) => {
              setGoal(e.target.value);
              setDirty(true);
            }}
            className="h-11 text-lg font-semibold"
            placeholder="e.g. 450000"
          />
        </div>
      </section>

      {error ? (
        <p className="rounded-2xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">
          {error}
        </p>
      ) : loading ? (
        <Skeleton className="h-80 w-full rounded-2xl" />
      ) : lines.length === 0 ? (
        <p className="rounded-2xl border border-border bg-card p-6 text-center text-sm text-muted-foreground">
          No packages set up for {monthLabel(month)} yet.
        </p>
      ) : (
        <>
          {/* 2. Packages */}
          <section className="mb-4 rounded-2xl border border-border bg-card p-4">
            <table className="w-full text-sm">
              <thead className="text-left text-[10px] uppercase tracking-wider text-muted-foreground">
                <tr>
                  <th className="py-1.5 font-medium">Package</th>
                  {history.map((h) => (
                    <th
                      key={h.month}
                      className="hidden py-1.5 text-right font-medium sm:table-cell"
                    >
                      Sold {shortMonth(h.month)}
                    </th>
                  ))}
                  <th className="py-1.5 text-right font-medium">3-month avg</th>
                  <th className="py-1.5 text-right font-medium">{shortMonth(month)} target</th>
                  <th className="py-1.5 text-right font-medium">
                    vs{" "}
                    {history.length ? shortMonth(history[history.length - 1].month) : "last month"}
                  </th>
                </tr>
              </thead>
              <tbody>
                {lines.map((l, i) => (
                  <tr key={l.product_id} className="border-t border-border">
                    <td className="py-2 pr-2 font-medium">
                      {products.get(l.product_id)?.name ?? "Package"}
                    </td>
                    {history.map((h) => (
                      <td
                        key={h.month}
                        className="hidden py-2 text-right tabular-nums text-muted-foreground sm:table-cell"
                      >
                        {h.sold.get(l.product_id) ?? 0}
                      </td>
                    ))}
                    <td className="py-2 text-right tabular-nums text-muted-foreground">
                      {avgOf(l.product_id)}
                    </td>
                    <td className="py-2 pl-2 text-right">
                      <Input
                        inputMode="numeric"
                        value={String(l.target)}
                        onChange={(e) => {
                          const v = Math.max(
                            0,
                            Math.floor(Number(e.target.value.replace(/\D/g, "")) || 0),
                          );
                          setLines((ls) => ls.map((x, j) => (j === i ? { ...x, target: v } : x)));
                          setDirty(true);
                        }}
                        className="ml-auto h-10 w-20 text-right text-base font-semibold"
                        aria-label={`Target for ${products.get(l.product_id)?.name ?? "package"}`}
                      />
                    </td>
                    <td className="py-2 pl-2 text-right text-xs font-semibold tabular-nums">
                      {changeLabel(
                        l.target,
                        history[history.length - 1]?.sold.get(l.product_id) ?? 0,
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="mt-3 flex items-baseline justify-between border-t border-border pt-3">
              <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Brings in
              </span>
              <span className="font-display text-2xl font-bold tabular-nums">
                {formatRand(bringsIn)}
              </span>
            </div>
          </section>

          {/* 3. How we get there */}
          <section className="mb-4 rounded-2xl border border-border bg-card p-4">
            <h2 className="font-display text-base font-semibold">
              Where the {packageTarget} sales come from
            </h2>
            <p className="mb-2 text-xs text-muted-foreground">
              How many of this month&apos;s package sales should come from each group, and who
              contacts them.
            </p>
            <ul className="divide-y divide-border">
              {groups.map((g, i) => (
                <li
                  key={g.group_key}
                  className="grid grid-cols-[1fr_5rem] items-center gap-2 py-2 sm:grid-cols-[1fr_5rem_12rem]"
                >
                  <span className="min-w-0">
                    <span className="block text-sm font-medium">{g.label}</span>
                    {groupSizes && groupSizes[g.group_key] != null ? (
                      <span className="block text-xs text-muted-foreground">
                        {GROUP_SIZE_LABEL[g.group_key] ?? "In this group now"}:{" "}
                        <span className="font-semibold text-foreground">
                          {groupSizes[g.group_key]}
                        </span>
                      </span>
                    ) : null}
                  </span>
                  <Input
                    inputMode="numeric"
                    value={String(g.target)}
                    onChange={(e) => {
                      const v = Math.max(
                        0,
                        Math.floor(Number(e.target.value.replace(/\D/g, "")) || 0),
                      );
                      setGroups((gs) => gs.map((x, j) => (j === i ? { ...x, target: v } : x)));
                      setDirty(true);
                    }}
                    className="h-10 text-right text-base font-semibold"
                    aria-label={`Target for ${g.label}`}
                  />
                  <Select
                    value={g.owner_id ?? NO_OWNER}
                    onValueChange={(v) => {
                      setGroups((gs) =>
                        gs.map((x, j) =>
                          j === i ? { ...x, owner_id: v === NO_OWNER ? null : v } : x,
                        ),
                      );
                      setDirty(true);
                    }}
                  >
                    <SelectTrigger
                      className="col-span-2 h-10 sm:col-span-1"
                      aria-label={`Owner for ${g.label}`}
                    >
                      <SelectValue placeholder="Owner" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NO_OWNER}>No owner yet</SelectItem>
                      {staff.map((s) => (
                        <SelectItem key={s.id} value={s.id}>
                          {s.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </li>
              ))}
            </ul>
            <p
              className={cn(
                "mt-2 border-t border-border pt-2 text-right text-sm font-semibold",
                groupsTotal === packageTarget ? "text-[#3d4f36]" : "text-orange-700",
              )}
            >
              Adds up to {groupsTotal} of {packageTarget} packages
            </p>
          </section>

          {/* 4. Publish */}
          <Button
            type="button"
            className="h-12 w-full gap-2 bg-[#a3b693] text-base text-white hover:bg-[#8fa67d]"
            disabled={saving}
            onClick={() => void publish()}
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            Publish to the team
          </Button>
          {dirty ? (
            <p className="mt-2 text-center text-xs text-muted-foreground">
              Changes aren&apos;t saved until you publish.
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}
