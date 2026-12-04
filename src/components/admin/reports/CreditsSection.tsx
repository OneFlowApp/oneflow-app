import { useEffect, useState } from "react";
import { CreditCard, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { StatCard } from "@/components/admin/StatCard";
import { ClientName } from "@/components/admin/ClientName";
import { SectionPeriodPicker, useSectionPeriod } from "@/components/admin/reports/SectionPeriod";
import { supabase } from "@/lib/supabase";
import { downloadReportCsv } from "@/lib/reportsCsv";
import { formatStudioDateNumeric } from "@/lib/timezone";

const SAGE = "#a3b693";
const NOT_CLASS_CREDITS = new Set(["mat_towel", "cafe", "staff"]);

type CreditRow = {
  id: string;
  profile_id: string | null;
  product_name: string | null;
  category: string | null;
  credits_total: number | null;
  credits_remaining: number | null;
  is_unlimited: boolean | null;
  expires_at: string | null;
  created_at: string | null;
  yoco_payment_id: string | null;
  profile?: { first_name?: string | null; last_name?: string | null; email?: string | null } | null;
};

type Expiring = {
  id: string;
  profileId: string | null;
  name: string;
  email: string;
  pass: string;
  left: number;
  expires: string;
};

type State = {
  loading: boolean;
  unlimitedActive: number;
  packsActive: number;
  creditsUnused: number;
  expiring30Credits: number;
  expiring30People: number;
  expiringList: Expiring[];
  soldCredits: number;
  soldPacks: number;
  soldUnlimited: number;
  usedOnPacks: number;
  usedOnUnlimited: number;
  expiredUnused: number;
};

const EMPTY: State = {
  loading: true,
  unlimitedActive: 0,
  packsActive: 0,
  creditsUnused: 0,
  expiring30Credits: 0,
  expiring30People: 0,
  expiringList: [],
  soldCredits: 0,
  soldPacks: 0,
  soldUnlimited: 0,
  usedOnPacks: 0,
  usedOnUnlimited: 0,
  expiredUnused: 0,
};

/** Reads every matching row (one request returns at most 1000). */
async function fetchAll<T>(build: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>) {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build(from, from + 999);
    if (error) break;
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < 1000) break;
  }
  return out;
}

const isClassCredit = (r: CreditRow) => !NOT_CLASS_CREDITS.has(String(r.category ?? ""));
const isComp = (id: string | null) =>
  !id || id === "manual_assignment" || id === "welcome_comp" || id === "comp_wellzone";

/**
 * Credits: what members hold right now (snapshot), and what happened in the chosen period:
 * credits sold, classes taken on passes, and credits that expired unused.
 */
export function CreditsSection() {
  const period = useSectionPeriod("month");
  const { startUtcIso, endUtcIso } = period.bounds;
  const [s, setS] = useState<State>(EMPTY);

  useEffect(() => {
    let cancelled = false;
    setS((x) => ({ ...x, loading: true }));
    void (async () => {
      const nowIso = new Date().toISOString();
      const in30 = new Date(Date.now() + 30 * 86400_000).toISOString();

      // Snapshot: passes still running now.
      const active = await fetchAll<CreditRow>((a, b) =>
        supabase
          .from("user_credits")
          .select(
            "id, profile_id, product_name, category, credits_total, credits_remaining, is_unlimited, expires_at, created_at, yoco_payment_id, profile:profile_id(first_name, last_name, email)",
          )
          .is("refunded_at", null)
          .gt("expires_at", nowIso)
          .order("id")
          .range(a, b),
      );
      let unlimitedActive = 0;
      let packsActive = 0;
      let creditsUnused = 0;
      let expiring30Credits = 0;
      const expiringPeople = new Set<string>();
      const expiringList: Expiring[] = [];
      for (const r of active) {
        if (!isClassCredit(r)) continue;
        if (r.is_unlimited) {
          unlimitedActive += 1;
          continue;
        }
        const left = Number(r.credits_remaining ?? 0);
        if (left <= 0) continue;
        packsActive += 1;
        creditsUnused += left;
        if (r.expires_at && r.expires_at <= in30) {
          expiring30Credits += left;
          if (r.profile_id) expiringPeople.add(r.profile_id);
          const p = Array.isArray(r.profile) ? r.profile[0] : r.profile;
          expiringList.push({
            id: r.id,
            profileId: r.profile_id,
            name: [p?.first_name, p?.last_name].filter(Boolean).join(" ").trim() || "—",
            email: p?.email ?? "",
            pass: r.product_name ?? "Pass",
            left,
            expires: r.expires_at,
          });
        }
      }
      expiringList.sort((x, y) => x.expires.localeCompare(y.expires));

      // Period: passes sold (by when recorded), excluding comps.
      const sold = await fetchAll<CreditRow>((a, b) =>
        supabase
          .from("user_credits")
          .select("id, category, credits_total, is_unlimited, yoco_payment_id, created_at")
          .is("refunded_at", null)
          .gte("created_at", startUtcIso)
          .lte("created_at", endUtcIso)
          .order("id")
          .range(a, b),
      );
      let soldCredits = 0;
      let soldPacks = 0;
      let soldUnlimited = 0;
      for (const r of sold) {
        if (!isClassCredit(r) || isComp(r.yoco_payment_id)) continue;
        if (r.is_unlimited) soldUnlimited += 1;
        else {
          soldPacks += 1;
          soldCredits += Number(r.credits_total ?? 0);
        }
      }

      // Period: classes taken on a pass.
      const used = await fetchAll<{ credit: { is_unlimited: boolean | null } | { is_unlimited: boolean | null }[] | null }>(
        (a, b) =>
          supabase
            .from("bookings")
            .select("credit:credit_id(is_unlimited), classes!inner(starts_at)")
            .eq("payment_method", "credit")
            .in("status", ["confirmed", "attended"])
            .gte("classes.starts_at", startUtcIso)
            .lte("classes.starts_at", endUtcIso)
            .order("id")
            .range(a, b),
      );
      let usedOnPacks = 0;
      let usedOnUnlimited = 0;
      for (const u of used) {
        const c = Array.isArray(u.credit) ? u.credit[0] : u.credit;
        if (c?.is_unlimited) usedOnUnlimited += 1;
        else usedOnPacks += 1;
      }

      // Period: credits that ran out of time unused.
      const expired = await fetchAll<CreditRow>((a, b) =>
        supabase
          .from("user_credits")
          .select("id, category, credits_remaining, is_unlimited")
          .is("refunded_at", null)
          .eq("is_unlimited", false)
          .gt("credits_remaining", 0)
          .gte("expires_at", startUtcIso)
          .lte("expires_at", endUtcIso < nowIso ? endUtcIso : nowIso)
          .order("id")
          .range(a, b),
      );
      const expiredUnused = expired
        .filter(isClassCredit)
        .reduce((acc, r) => acc + Number(r.credits_remaining ?? 0), 0);

      if (cancelled) return;
      setS({
        loading: false,
        unlimitedActive,
        packsActive,
        creditsUnused,
        expiring30Credits,
        expiring30People: expiringPeople.size,
        expiringList,
        soldCredits,
        soldPacks,
        soldUnlimited,
        usedOnPacks,
        usedOnUnlimited,
        expiredUnused,
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [startUtcIso, endUtcIso]);

  const exportExpiring = () =>
    downloadReportCsv(`credits-expiring-${new Date().toISOString().slice(0, 10)}.csv`, [
      ["Member", "Email", "Pass", "Credits left", "Expires"],
      ...s.expiringList.map((e) => [e.name, e.email, e.pass, String(e.left), formatStudioDateNumeric(e.expires)]),
    ]);

  const v = (n: number) => (s.loading ? "…" : n.toLocaleString());

  return (
    <section>
      <h3 className="mb-3 font-display text-sm font-bold uppercase tracking-wide" style={{ color: SAGE }}>
        Credits
      </h3>

      <p className="mb-2 text-xs font-semibold text-[#3d4f36]">Right now</p>
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label="Unlimited passes running" value={v(s.unlimitedActive)} icon={<CreditCard className="h-4 w-4" />} />
        <StatCard label="Class packs with credits left" value={v(s.packsActive)} />
        <StatCard label="Unused class credits" value={v(s.creditsUnused)} />
        <StatCard
          label="Expiring in 30 days"
          value={s.loading ? "…" : `${s.expiring30Credits.toLocaleString()} credits`}
          delta={s.loading ? undefined : `${s.expiring30People} member${s.expiring30People === 1 ? "" : "s"}`}
        />
      </div>

      <div className="mt-6">
        <SectionPeriodPicker period={period} title="Credits period" />
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <StatCard
            label="Class packs sold"
            value={v(s.soldPacks)}
            delta={s.loading ? undefined : `${s.soldCredits.toLocaleString()} class credits`}
          />
          <StatCard label="Unlimited passes sold" value={v(s.soldUnlimited)} />
          <StatCard
            label="Classes taken on a pass"
            value={v(s.usedOnPacks + s.usedOnUnlimited)}
            delta={
              s.loading
                ? undefined
                : `${s.usedOnPacks.toLocaleString()} on class packs · ${s.usedOnUnlimited.toLocaleString()} on unlimited`
            }
          />
          <StatCard label="Credits expired unused" value={v(s.expiredUnused)} />
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          Sold = paid passes recorded in this period (comps left out). Classes taken = booked or attended classes in this
          period paid with a pass. Expired unused = class credits whose pass ended in this period with credits still on it.
          Mat &amp; towel, café and staff passes aren't counted.
        </p>
      </div>

      <div className="mt-6">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-semibold text-[#3d4f36]">
            Credits expiring in the next 30 days ({s.expiringList.length})
          </p>
          <Button type="button" variant="outline" size="sm" onClick={exportExpiring} disabled={s.expiringList.length === 0}>
            <Download className="mr-1.5 h-4 w-4" />
            Export CSV
          </Button>
        </div>
        <div className="overflow-x-auto rounded-2xl border border-border bg-card">
          {s.loading ? (
            <div className="space-y-2 p-4">
              <Skeleton className="h-5 w-full" />
              <Skeleton className="h-5 w-2/3" />
            </div>
          ) : s.expiringList.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">No class credits expiring in the next 30 days.</p>
          ) : (
            <table className="w-full min-w-[560px] text-left text-sm">
              <thead className="bg-muted/40 text-xs uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="px-3 py-2">Member</th>
                  <th className="px-3 py-2">Pass</th>
                  <th className="px-3 py-2 text-right">Credits left</th>
                  <th className="px-3 py-2">Expires</th>
                </tr>
              </thead>
              <tbody>
                {s.expiringList.map((e) => (
                  <tr key={e.id} className="border-t border-border">
                    <td className="px-3 py-2">
                      <ClientName profileId={e.profileId} className="font-medium">
                        {e.name}
                      </ClientName>
                      <span className="block text-xs text-muted-foreground">{e.email}</span>
                    </td>
                    <td className="px-3 py-2">{e.pass}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{e.left}</td>
                    <td className="px-3 py-2 tabular-nums">{formatStudioDateNumeric(e.expires)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </section>
  );
}
