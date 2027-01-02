import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronDown, Loader2 } from "lucide-react";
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
  GROUP_HELP,
  GROUP_STEPS,
  HOW_TARGETS_WORK,
  tally,
  TZ,
  type GroupSummary,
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

function shortMonth(monthKey: string) {
  const [y, m] = monthKey.split("-").map(Number);
  return new Intl.DateTimeFormat("en-GB", { month: "short", timeZone: "UTC" }).format(
    new Date(Date.UTC(y, m - 1, 1)),
  );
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
  const [lines, setLines] = useState<TargetLine[]>([]);
  const [groups, setGroups] = useState<TargetGroup[]>([]);
  const [products, setProducts] = useState<Map<string, Product>>(new Map());
  const [staff, setStaff] = useState<Staff[]>([]);
  // Sold in each of the last three months (oldest first), for the data columns.
  const [history, setHistory] = useState<{ month: string; sold: Map<string, number> }[]>([]);
  const [groupSizes, setGroupSizes] = useState<GroupSummary | null>(null);
  const [lastGroupSizes, setLastGroupSizes] = useState<GroupSummary | null>(null);
  const [showDropIns, setShowDropIns] = useState(false);
  const [showHow, setShowHow] = useState(false);
  const [openGroup, setOpenGroup] = useState<string | null>(null);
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
    const [mRes, pRes, grRes] = await Promise.all([
      supabase
        .from("sales_target_months")
        .select("status, published_at")
        .eq("month", first)
        .maybeSingle(),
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
    const err = mRes.error ?? pRes.error ?? grRes.error;
    if (err) {
      setError(supabaseErrorMessage(err, "Could not load targets"));
      setLoading(false);
      return;
    }
    let nextLines = (pRes.data ?? []) as TargetLine[];
    let nextGroups = (grRes.data ?? []) as TargetGroup[];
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
        const [pp, pg] = await Promise.all([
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
        ]);
        nextLines = (pp.data ?? []) as TargetLine[];
        nextGroups = (pg.data ?? []) as TargetGroup[];
      }
    }
    setIsNew(!exists);
    setStatus(mRes.data ? (mRes.data as { status: string; published_at: string | null }) : null);
    setLines(nextLines);
    setGroups(nextGroups);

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
    // People in each group and package sales from them: this month so far, and last month.
    const [sizes, lastSizes] = await Promise.all([
      supabase.rpc("sales_target_group_summary", { p_month: first }),
      supabase.rpc("sales_target_group_summary", { p_month: `${addMonths(month, -1)}-01` }),
    ]);
    setGroupSizes(sizes.error ? null : (sizes.data as GroupSummary));
    setLastGroupSizes(lastSizes.error ? null : (lastSizes.data as GroupSummary));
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
    const goalZar = Math.round(bringsIn);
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
      toast.success(`${monthLabel(month)} targets saved. The team can see them now.`);
      setKnownMonths((k) => (k.includes(month) ? k : [...k, month]));
      await load();
    } catch (e) {
      toast.error(supabaseErrorMessage(e, "Could not save"));
    } finally {
      setSaving(false);
    }
  };

  const setTarget = (productId: string, raw: string) => {
    const v = Math.max(0, Math.floor(Number(raw.replace(/\D/g, "")) || 0));
    setLines((ls) => ls.map((x) => (x.product_id === productId ? { ...x, target: v } : x)));
    setDirty(true);
  };
  const lastMonth = history[history.length - 1];
  const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 100)}%` : "—");
  const lastLabel = monthLabel(addMonths(month, -1)).split(" ")[0];
  const thisLabel = monthLabel(month).split(" ")[0];
  const dataLine = (productId: string) =>
    lastMonth
      ? `${shortMonth(lastMonth.month)} ${lastMonth.sold.get(productId) ?? 0} · 3 month avg ${avgOf(productId)}`
      : "";
  const packageLines = lines.filter((l) => l.line_kind === "package");
  const dropInLines = lines.filter((l) => l.line_kind === "drop_in");
  const dropInTotal = dropInLines.reduce((sum, l) => sum + l.target, 0);
  const dropInLastMonth = lastMonth
    ? dropInLines.reduce((sum, l) => sum + (lastMonth.sold.get(l.product_id) ?? 0), 0)
    : 0;

  // A plain function (not a component), so typing keeps focus in the box.
  const targetInput = (l: TargetLine) => (
    <Input
      inputMode="numeric"
      value={String(l.target)}
      onChange={(e) => setTarget(l.product_id, e.target.value)}
      className="h-10 w-20 shrink-0 text-right text-base font-semibold"
      aria-label={`Target for ${products.get(l.product_id)?.name ?? "package"}`}
    />
  );

  return (
    <div className="mx-auto max-w-xl">
      <PageHeader
        title="Set targets"
        description={
          isNew
            ? "New month: started from last month's targets"
            : status?.status === "published"
              ? `Saved${status.published_at ? ` ${new Date(status.published_at).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}` : ""}. The team can see these.`
              : "Not saved yet. The team can't see these until you save."
        }
        actions={
          <Select value={month} onValueChange={setMonth}>
            <SelectTrigger className="h-10 w-40" aria-label="Month">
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
        }
      />

      {error ? (
        <p className="rounded-2xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">
          {error}
        </p>
      ) : loading ? (
        <Skeleton className="h-96 w-full rounded-2xl" />
      ) : lines.length === 0 ? (
        <p className="rounded-2xl border border-border bg-card p-6 text-center text-sm text-muted-foreground">
          No packages set up for {monthLabel(month)} yet.
        </p>
      ) : (
        <>
          {/* How targets work */}
          <section className="mb-4 rounded-2xl border border-border bg-card px-4 py-3">
            <button
              type="button"
              onClick={() => setShowHow((v) => !v)}
              className="flex w-full items-center justify-between text-left text-sm font-semibold"
              aria-expanded={showHow}
            >
              How targets work
              <ChevronDown
                className={cn("h-4 w-4 transition-transform", showHow && "rotate-180")}
                aria-hidden
              />
            </button>
            {showHow ? (
              <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-sm text-muted-foreground">
                {HOW_TARGETS_WORK.map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ol>
            ) : null}
          </section>

          {/* Packages */}
          <section className="mb-4 rounded-2xl border border-border bg-card px-4">
            <ul className="divide-y divide-border">
              {packageLines.map((l) => (
                <li key={l.product_id} className="flex items-center justify-between gap-3 py-3">
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium">
                      {products.get(l.product_id)?.name ?? "Package"}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {dataLine(l.product_id)}
                    </span>
                  </span>
                  {targetInput(l)}
                </li>
              ))}
              {dropInLines.length ? (
                <li className="py-3">
                  <button
                    type="button"
                    onClick={() => setShowDropIns((v) => !v)}
                    className="flex w-full items-center justify-between gap-3 text-left"
                    aria-expanded={showDropIns}
                  >
                    <span className="min-w-0">
                      <span className="flex items-center gap-1 text-sm font-medium">
                        Drop ins
                        <ChevronDown
                          className={cn(
                            "h-4 w-4 transition-transform",
                            showDropIns && "rotate-180",
                          )}
                          aria-hidden
                        />
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {lastMonth ? `${shortMonth(lastMonth.month)} ${dropInLastMonth} · ` : ""}
                        Tap to set Mat, Reformer and Wellzone
                      </span>
                    </span>
                    <span className="flex h-10 w-20 shrink-0 items-center justify-end rounded-md border border-border px-3 text-base font-semibold tabular-nums">
                      {dropInTotal}
                    </span>
                  </button>
                  {showDropIns ? (
                    <ul className="mt-2 space-y-2 border-l-2 border-border pl-3">
                      {dropInLines.map((l) => (
                        <li key={l.product_id} className="flex items-center justify-between gap-3">
                          <span className="min-w-0">
                            <span className="block truncate text-sm">
                              {products.get(l.product_id)?.name ?? "Drop in"}
                            </span>
                            <span className="block truncate text-xs text-muted-foreground">
                              {dataLine(l.product_id)}
                            </span>
                          </span>
                          {targetInput(l)}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              ) : null}
              <li className="flex items-baseline justify-between gap-3 py-3">
                <span className="text-sm font-semibold">Brings in</span>
                <span className="font-display text-xl font-bold tabular-nums">
                  {formatRand(bringsIn)}
                </span>
              </li>
            </ul>
          </section>

          {/* Who to contact */}
          <section className="mb-4 rounded-2xl border border-border bg-card px-4 pt-3">
            <h2 className="font-display text-base font-semibold">Who to contact</h2>
            <p className="text-xs text-muted-foreground">
              Package sales to get from each group, and who contacts them.
            </p>
            <ul className="divide-y divide-border">
              {groups.map((g, i) => (
                <li key={g.group_key} className="grid gap-2 py-3">
                  <div className="flex items-center justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => setOpenGroup((k) => (k === g.group_key ? null : g.group_key))}
                      className="min-w-0 text-left"
                      aria-expanded={openGroup === g.group_key}
                    >
                      <span className="flex items-center gap-1 text-sm font-medium">
                        {g.label}
                        <ChevronDown
                          className={cn(
                            "h-4 w-4 shrink-0 transition-transform",
                            openGroup === g.group_key && "rotate-180",
                          )}
                          aria-hidden
                        />
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        {groupSizes?.[g.group_key] != null
                          ? `${groupSizes[g.group_key].people} people · `
                          : ""}
                        {GROUP_HELP[g.group_key] ?? ""}
                      </span>
                    </button>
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
                      className="h-10 w-20 shrink-0 text-right text-base font-semibold"
                      aria-label={`Target for ${g.label}`}
                    />
                  </div>
                  {openGroup === g.group_key ? (
                    <div className="rounded-xl bg-muted/50 p-3 text-xs">
                      <p className="font-semibold">Who&apos;s in this group</p>
                      <ol className="mt-1 list-decimal space-y-1 pl-4 text-muted-foreground">
                        {(GROUP_STEPS[g.group_key] ?? []).map((t) => (
                          <li key={t}>{t}</li>
                        ))}
                      </ol>
                      <p className="mt-3 font-semibold">The numbers</p>
                      <ol className="mt-1 list-decimal space-y-1 pl-4 text-muted-foreground">
                        {lastGroupSizes?.[g.group_key] ? (
                          <li>
                            {lastLabel}: {lastGroupSizes[g.group_key].people} people,{" "}
                            {lastGroupSizes[g.group_key].counted} bought a package (
                            {pct(
                              lastGroupSizes[g.group_key].counted,
                              lastGroupSizes[g.group_key].people,
                            )}
                            ).
                          </li>
                        ) : null}
                        {groupSizes?.[g.group_key] ? (
                          <li>
                            {thisLabel} so far: {groupSizes[g.group_key].people} people,{" "}
                            {groupSizes[g.group_key].counted} bought (
                            {groupSizes[g.group_key].online} online).
                          </li>
                        ) : null}
                        {groupSizes?.[g.group_key] ? (
                          <li>
                            A target of {g.target} means{" "}
                            {pct(g.target, groupSizes[g.group_key].people)} of the people in it
                            today buy a package.
                          </li>
                        ) : null}
                      </ol>
                    </div>
                  ) : null}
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
                    <SelectTrigger className="h-9" aria-label={`Owner for ${g.label}`}>
                      <SelectValue placeholder="Owner" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NO_OWNER}>Owner: choose</SelectItem>
                      {staff.map((s) => (
                        <SelectItem key={s.id} value={s.id}>
                          Owner: {s.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </li>
              ))}
            </ul>
            <p
              className={cn(
                "border-t border-border py-3 text-right text-sm font-semibold",
                groupsTotal === packageTarget ? "text-[#3d4f36]" : "text-orange-700",
              )}
            >
              Adds up to {groupsTotal} of {packageTarget} packages
            </p>
          </section>

          <Button
            type="button"
            className="h-12 w-full gap-2 bg-[#a3b693] text-base text-white hover:bg-[#8fa67d]"
            disabled={saving}
            onClick={() => void publish()}
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            Save targets
          </Button>
          {dirty ? (
            <p className="mt-2 text-center text-xs text-muted-foreground">
              Changes aren&apos;t saved yet.
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}
