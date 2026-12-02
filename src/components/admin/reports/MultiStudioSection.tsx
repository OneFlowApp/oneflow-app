import { useEffect, useMemo, useState } from "react";
import { Download, MapPin } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { StatCard } from "@/components/admin/StatCard";
import { supabase } from "@/lib/supabase";
import { downloadReportCsv } from "@/lib/reportsCsv";
import { isRecordedYocoPayment } from "@/lib/yocoDisplay";
import { formatStudioDateNumeric } from "@/lib/timezone";

const SAGE = "#a3b693";

type Row = {
  id: string;
  client: string;
  email: string;
  phone: string;
  pack: string;
  seeker: boolean;
  creditsLeft: string;
  bought: string | null;
  expires: string | null;
  paid: string;
};

function paidLabel(id: string | null): string {
  if (isRecordedYocoPayment(id)) return "Online (Yoco)";
  if (id?.startsWith("manual_green_point")) return "Paid at Green Point";
  if (id?.startsWith("manual_studio")) return "Paid at Longkloof desk";
  return "Comp / assigned";
}

/**
 * Everyone who currently holds an active Longkloof & Green Point pass (The Seeker included).
 * "As of now", not tied to the period picker. One row per member per pass; a Seeker's Wellzone and
 * Reformer extras are Longkloof-only parts of the same pass, so they aren't listed separately.
 */
export function MultiStudioSection() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      // Guides are left out: their both-studio access is a staff perk, not a member pass.
      const { data: guideRows } = await supabase.from("guides").select("profile_id");
      const guideIds = new Set(
        ((guideRows ?? []) as { profile_id: string | null }[]).map((g) => g.profile_id).filter(Boolean) as string[],
      );
      const { data, error: err } = await supabase
        .from("user_credits")
        .select(
          "id, profile_id, product_name, access_scope, upgraded_at, is_unlimited, credits_remaining, purchased_at, expires_at, refunded_at, yoco_payment_id, products ( name ), profile:profile_id ( first_name, last_name, email, phone )",
        )
        .is("refunded_at", null)
        .or("access_scope.eq.open_access,upgraded_at.not.is.null,product_name.ilike.*seeker*")
        .order("purchased_at", { ascending: false })
        .limit(5000);
      if (cancelled) return;
      if (err) {
        setError(err.message);
        setRows([]);
        return;
      }
      const now = Date.now();
      const out: Row[] = [];
      for (const r of (data ?? []) as Record<string, any>[]) {
        if (r.profile_id && guideIds.has(String(r.profile_id))) continue;
        if (r.expires_at && Date.parse(r.expires_at) <= now) continue;
        if (!r.is_unlimited && !(Number(r.credits_remaining) > 0)) continue;
        const prod = Array.isArray(r.products) ? r.products[0] : r.products;
        const p = Array.isArray(r.profile) ? r.profile[0] : r.profile;
        const pack = String(r.product_name ?? prod?.name ?? "—").trim();
        out.push({
          id: String(r.id),
          client: [p?.first_name, p?.last_name].filter(Boolean).join(" ").trim() || "—",
          email: p?.email ?? "",
          phone: p?.phone ?? "",
          pack,
          seeker: /seeker/i.test(pack),
          creditsLeft: r.is_unlimited ? "Unlimited" : String(r.credits_remaining ?? 0),
          bought: r.purchased_at ?? null,
          expires: r.expires_at ?? null,
          paid: paidLabel(r.yoco_payment_id ?? null),
        });
      }
      out.sort((a, b) => Number(b.seeker) - Number(a.seeker) || a.client.localeCompare(b.client));
      setRows(out);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const counts = useMemo(() => {
    const list = rows ?? [];
    return {
      clients: new Set(list.map((r) => `${r.client}|${r.email}`)).size,
      seekers: new Set(list.filter((r) => r.seeker).map((r) => `${r.client}|${r.email}`)).size,
    };
  }, [rows]);

  const exportCsv = () => {
    if (!rows) return;
    downloadReportCsv(`multi-studio-members-${new Date().toISOString().slice(0, 10)}.csv`, [
      ["Client", "Email", "Phone", "Pack", "Seeker", "Credits left", "Bought", "Expires", "Paid"],
      ...rows.map((r) => [
        r.client,
        r.email,
        r.phone,
        r.pack,
        r.seeker ? "Yes" : "",
        r.creditsLeft,
        r.bought ? formatStudioDateNumeric(r.bought) : "",
        r.expires ? formatStudioDateNumeric(r.expires) : "",
        r.paid,
      ]),
    ]);
  };

  return (
    <section>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-display text-sm font-bold uppercase tracking-wide" style={{ color: SAGE }}>
          Longkloof &amp; Green Point members
        </h3>
        <Button type="button" variant="outline" size="sm" onClick={exportCsv} disabled={!rows || rows.length === 0}>
          <Download className="mr-1.5 h-4 w-4" />
          Export CSV
        </Button>
      </div>
      <p className="mb-3 text-xs text-muted-foreground">
        Everyone with an active pass for both studios right now, The Seeker included. Guides are left out. Not affected by the period above.
      </p>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <StatCard
          label="Members with both-studio access"
          value={rows ? counts.clients.toLocaleString() : "…"}
          icon={<MapPin className="h-4 w-4" />}
        />
        <StatCard label="Of whom on The Seeker" value={rows ? counts.seekers.toLocaleString() : "…"} />
      </div>

      {error && <p className="mt-3 text-sm text-destructive">Could not load: {error}</p>}

      <div className="mt-4 overflow-x-auto rounded-2xl border border-border bg-card">
        {!rows ? (
          <div className="space-y-2 p-4">
            <Skeleton className="h-5 w-full" />
            <Skeleton className="h-5 w-full" />
            <Skeleton className="h-5 w-2/3" />
          </div>
        ) : rows.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">No active both-studio passes.</p>
        ) : (
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead className="bg-muted/40 text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th className="px-3 py-2">Client</th>
                <th className="px-3 py-2">Contact</th>
                <th className="px-3 py-2">Pack</th>
                <th className="px-3 py-2">Credits left</th>
                <th className="px-3 py-2">Bought</th>
                <th className="px-3 py-2">Expires</th>
                <th className="px-3 py-2">Paid</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-t border-border align-top">
                  <td className="px-3 py-2 font-medium">{r.client}</td>
                  <td className="px-3 py-2 text-xs text-muted-foreground">
                    <div>{r.email}</div>
                    <div>{r.phone}</div>
                  </td>
                  <td className="px-3 py-2">
                    {r.pack}
                    {r.seeker && (
                      <span className="ml-2 rounded-full bg-[#eef3e8] px-2 py-0.5 text-[10px] font-semibold text-[#4a6b3c]">
                        Seeker
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 tabular-nums">{r.creditsLeft}</td>
                  <td className="px-3 py-2 tabular-nums">{r.bought ? formatStudioDateNumeric(r.bought) : ""}</td>
                  <td className="px-3 py-2 tabular-nums">{r.expires ? formatStudioDateNumeric(r.expires) : ""}</td>
                  <td className="px-3 py-2 text-xs">{r.paid}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}
