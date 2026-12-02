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
  /** How the pass was paid: Online (Yoco) / Card or cash at a desk / Comp. */
  how: string;
  /** Where the money was taken. */
  where: string;
  /** What they paid for the pass, in rand (0 for comps). */
  amount: number;
  /** Upgrade to both studios bought separately, e.g. "R350 at Longkloof desk". */
  upgrade: string;
  upgradeAmount: number;
};

function howAndWhere(id: string | null): { how: string; where: string; online: boolean; desk: boolean } {
  if (isRecordedYocoPayment(id)) return { how: "Online (Yoco)", where: "App / website", online: true, desk: false };
  if (id?.startsWith("manual_green_point"))
    return { how: "Mindbody (De Waterkant)", where: "De Waterkant", online: false, desk: true };
  if (id?.startsWith("manual_studio")) return { how: "Card / cash at the desk", where: "Longkloof desk", online: false, desk: true };
  return { how: "Comp / assigned", where: "—", online: false, desk: false };
}

const UPGRADE_WHERE: Record<string, string> = {
  studio: "Longkloof desk",
  green_point: "De Waterkant",
  none: "no charge",
};

const rand = (n: number) => `R${Math.round(n).toLocaleString("en-ZA")}`;

/**
 * Everyone who currently holds an active Longkloof & Green Point pass (The Seeker included).
 * "As of now", not tied to the period picker. One row per package bought (a Seeker's Wellzone and
 * Reformer parts are shown as the one package), with how, where and how much they paid.
 * Guides are left out.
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
      const nowIso = new Date().toISOString();
      const { data, error: err } = await supabase
        .from("user_credits")
        .select(
          "id, profile_id, product_id, product_name, access_scope, upgraded_at, is_unlimited, credits_remaining, purchased_at, created_at, expires_at, refunded_at, yoco_payment_id, amount_paid_zar, products ( name, price_zar ), profile:profile_id ( first_name, last_name, email, phone )",
        )
        .is("refunded_at", null)
        .or("access_scope.eq.open_access,upgraded_at.not.is.null,product_name.ilike.*seeker*")
        .order("created_at", { ascending: false })
        .limit(5000);
      if (cancelled) return;
      if (err) {
        setError(err.message);
        setRows([]);
        return;
      }

      // One package per purchase: online parts share a Yoco payment; desk loads share product + time.
      type Group = { rows: Record<string, any>[] };
      const groups = new Map<string, Group>();
      for (const r of (data ?? []) as Record<string, any>[]) {
        if (r.profile_id && guideIds.has(String(r.profile_id))) continue;
        if (r.expires_at && r.expires_at <= nowIso) continue;
        const pay = howAndWhere(r.yoco_payment_id ?? null);
        const key = pay.online
          ? `y|${r.yoco_payment_id}`
          : [r.profile_id, r.product_id ?? r.product_name, r.yoco_payment_id, String(r.created_at ?? "").slice(0, 16)].join("|");
        const g = groups.get(key) ?? { rows: [] };
        g.rows.push(r);
        groups.set(key, g);
      }

      const creditIds = [...groups.values()].flatMap((g) => g.rows.map((r) => String(r.id)));
      const upgrades = new Map<string, { amount: number; where: string }>();
      for (let i = 0; i < creditIds.length; i += 150) {
        const { data: up } = await supabase
          .from("credit_access_upgrades")
          .select("credit_id, amount_zar, paid_where")
          .in("credit_id", creditIds.slice(i, i + 150));
        for (const u of (up ?? []) as { credit_id: string; amount_zar: number | null; paid_where: string }[]) {
          upgrades.set(u.credit_id, { amount: Number(u.amount_zar ?? 0) || 0, where: u.paid_where });
        }
      }
      if (cancelled) return;

      const out: Row[] = [];
      for (const g of groups.values()) {
        const usable = g.rows.some((r) => r.is_unlimited || Number(r.credits_remaining) > 0);
        if (!usable) continue;
        const first = g.rows[0];
        const prod = Array.isArray(first.products) ? first.products[0] : first.products;
        const p = Array.isArray(first.profile) ? first.profile[0] : first.profile;
        const pack = String(prod?.name ?? first.product_name ?? "—").replace(/ - [^-]+$/, "").trim();
        const pay = howAndWhere(first.yoco_payment_id ?? null);
        const paidParts = g.rows.map((r) => Number(r.amount_paid_zar ?? 0) || 0);
        const amount = pay.online
          ? Math.max(0, ...paidParts) || Number(prod?.price_zar ?? 0) || 0
          : pay.desk
            ? paidParts.reduce((a, b) => a + b, 0)
            : 0;
        const up = g.rows.map((r) => upgrades.get(String(r.id))).find(Boolean);
        const main = g.rows.find((r) => r.is_unlimited) ?? g.rows[0];
        out.push({
          id: String(first.id),
          client: [p?.first_name, p?.last_name].filter(Boolean).join(" ").trim() || "—",
          email: p?.email ?? "",
          phone: p?.phone ?? "",
          pack,
          seeker: /seeker/i.test(pack),
          creditsLeft: main.is_unlimited ? "Unlimited" : String(main.credits_remaining ?? 0),
          bought: (pay.online ? first.purchased_at : first.created_at) ?? first.created_at ?? null,
          expires: g.rows.map((r) => r.expires_at).filter(Boolean).sort().pop() ?? null,
          how: pay.how,
          where: pay.where,
          amount,
          upgrade: up ? (up.where === "none" ? "Upgrade, no charge" : `${rand(up.amount)} at ${UPGRADE_WHERE[up.where] ?? up.where}`) : "",
          upgradeAmount: up?.amount ?? 0,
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
      [
        "Client",
        "Email",
        "Phone",
        "Package",
        "Seeker",
        "Credits left",
        "Bought",
        "Expires",
        "How paid",
        "Where paid",
        "Amount paid (R)",
        "Upgrade",
        "Upgrade amount (R)",
      ],
      ...rows.map((r) => [
        r.client,
        r.email,
        r.phone,
        r.pack,
        r.seeker ? "Yes" : "",
        r.creditsLeft,
        r.bought ? formatStudioDateNumeric(r.bought) : "",
        r.expires ? formatStudioDateNumeric(r.expires) : "",
        r.how,
        r.where,
        String(Math.round(r.amount)),
        r.upgrade,
        r.upgradeAmount ? String(Math.round(r.upgradeAmount)) : "",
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
        Everyone with an active pass for both studios right now, The Seeker included. One line per package, with how,
        where and how much they paid (an upgrade to both studios bought separately is shown on its own). Guides are left
        out. Not affected by the period above.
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
          <table className="w-full min-w-[980px] text-left text-sm">
            <thead className="bg-muted/40 text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th className="px-3 py-2">Client</th>
                <th className="px-3 py-2">Contact</th>
                <th className="px-3 py-2">Package</th>
                <th className="px-3 py-2">Credits left</th>
                <th className="px-3 py-2">Bought</th>
                <th className="px-3 py-2">Expires</th>
                <th className="px-3 py-2">How paid</th>
                <th className="px-3 py-2">Where</th>
                <th className="px-3 py-2 text-right">Paid</th>
                <th className="px-3 py-2">Upgrade</th>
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
                  <td className="px-3 py-2 text-xs">{r.how}</td>
                  <td className="px-3 py-2 text-xs">{r.where}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{r.how.startsWith("Comp") ? "—" : r.amount > 0 ? rand(r.amount) : "Not recorded"}</td>
                  <td className="px-3 py-2 text-xs">{r.upgrade}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}
