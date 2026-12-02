import { useEffect, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { EMPTY_DETAILS, missingDetails, type GuideInvoiceDetails } from "@/lib/guideInvoice";

type Gap = { name: string; missing: string[] };

/** Payouts (directors): active guides who can't submit next pay run because their invoicing details are incomplete. */
export function IncompleteGuideDetails() {
  const [gaps, setGaps] = useState<Gap[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const { data: guides } = await supabase
        .from("guides")
        .select("profile_id, is_active, profile:profile_id(first_name, last_name)")
        .or("is_active.eq.true,is_active.is.null");
      const rows = ((guides ?? []) as Record<string, any>[]).filter((g) => g.profile_id);
      const ids = rows.map((g) => String(g.profile_id));
      const { data: details } = ids.length
        ? await supabase.from("guide_invoice_details").select("*").in("profile_id", ids)
        : { data: [] };
      const byId = new Map(((details ?? []) as Record<string, unknown>[]).map((d) => [String(d.profile_id), d]));
      const out: Gap[] = [];
      for (const g of rows) {
        const raw = byId.get(String(g.profile_id));
        const d: GuideInvoiceDetails = { ...EMPTY_DETAILS };
        if (raw) for (const k of Object.keys(d) as (keyof GuideInvoiceDetails)[]) d[k] = String(raw[k] ?? "");
        const missing = raw ? missingDetails(d) : ["all details"];
        if (missing.length === 0) continue;
        const p = Array.isArray(g.profile) ? g.profile[0] : g.profile;
        out.push({ name: [p?.first_name, p?.last_name].filter(Boolean).join(" ").trim() || "Guide", missing });
      }
      out.sort((a, b) => a.name.localeCompare(b.name));
      if (!cancelled) setGaps(out);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (!gaps || gaps.length === 0) return null;
  return (
    <div className="mb-4 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
      <p className="flex items-center gap-2 font-semibold">
        <AlertTriangle className="h-4 w-4" aria-hidden />
        {gaps.length} guide{gaps.length === 1 ? " hasn't" : "s haven't"} completed their invoicing details
      </p>
      <p className="mt-0.5 text-xs">
        They can't submit an invoice for the next pay run until they do (Payouts → My invoice → Your invoicing
        details).
      </p>
      <ul className="mt-2 space-y-0.5 text-xs">
        {gaps.map((g) => (
          <li key={g.name}>
            <span className="font-medium">{g.name}</span>: missing {g.missing.join(", ")}
          </li>
        ))}
      </ul>
    </div>
  );
}
