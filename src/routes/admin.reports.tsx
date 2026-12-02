import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { CreditCard } from "lucide-react";
import { PageHeader } from "@/components/admin/PageHeader";
import { StatCard } from "@/components/admin/StatCard";
import { PeriodToggle } from "@/components/admin/reports/PeriodToggle";
import { RevenueSection } from "@/components/admin/reports/RevenueSection";
import { AttendanceSection } from "@/components/admin/reports/AttendanceSection";
import { ReportAssistant } from "@/components/admin/reports/ReportAssistant";
import { useAuth } from "@/contexts/auth";
import { hasRole } from "@/lib/roleAccess";
import { CreditsSection } from "@/components/admin/reports/CreditsSection";
import { SectionPeriodPicker, useSectionPeriod } from "@/components/admin/reports/SectionPeriod";
import { MultiStudioSection } from "@/components/admin/reports/MultiStudioSection";
import { MembersSection } from "@/components/admin/reports/MembersSection";
import { GuidesSection } from "@/components/admin/reports/GuidesSection";
import { ReconciliationSection } from "@/components/admin/reports/ReconciliationSection";
import { supabase } from "@/lib/supabase";
import {
  jhbPeriodBounds,
  type PeriodBounds,
  type PeriodMode,
} from "@/lib/reportsPeriod";
import { STUDIO_TIMEZONE, todayDateKey } from "@/lib/timezone";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/admin/reports")({
  head: () => ({
    meta: [{ title: "Reports — One Flow Admin" }],
  }),
  component: ReportsPage,
});

const SAGE = "#a3b693";
const SAGE_DARK = "#7d9268";
const SAGE_LIGHT = "#c5d4b8";
const SAGE_BORDER = "border-[#c5d4b8]/80";

type LegacyState = {
  loading: boolean;
  creditsSoldUnits: number;
  creditsUsedProxy: number;
  creditsExpiring30d: number;
};

const EMPTY_LEGACY: LegacyState = {
  loading: true,
  creditsSoldUnits: 0,
  creditsUsedProxy: 0,
  creditsExpiring30d: 0,
};

const REPORT_ASSISTANT_ON = false;

function ReportsPage() {
  const { profile } = useAuth();
  const isDirector = hasRole(profile, "director");
  const [mode, setMode] = useState<PeriodMode>("weekly");
  const today = useMemo(() => todayDateKey(STUDIO_TIMEZONE), []);
  const [customFrom, setCustomFrom] = useState(today);
  const [customTo, setCustomTo] = useState(today);
  const [state, setState] = useState<LegacyState>(EMPTY_LEGACY);

  const attendancePeriod = useSectionPeriod("month");
  const membersPeriod = useSectionPeriod("month");

  const bounds: PeriodBounds = useMemo(
    () => jhbPeriodBounds(mode, { fromDateKey: customFrom, toDateKey: customTo }),
    [mode, customFrom, customTo],
  );

  const load = useCallback(async () => {
    const { startUtcIso, endUtcIso } = bounds;
    setState((s) => ({ ...s, loading: true }));

    const now = new Date();
    const in30 = new Date(now);
    in30.setDate(in30.getDate() + 30);

    const [expiringRes, creditsSoldRes, attendedCreditCountRes] = await Promise.all([
      supabase
        .from("user_credits")
        .select("credits_remaining")
        .gt("credits_remaining", 0)
        .gte("expires_at", now.toISOString())
        .lte("expires_at", in30.toISOString())
        .is("refunded_at", null),
      supabase
        .from("user_credits")
        .select("credits_total")
        .gte("purchased_at", startUtcIso)
        .lte("purchased_at", endUtcIso)
        .is("refunded_at", null),
      supabase
        .from("bookings")
        .select("id, classes!inner(starts_at)", { count: "exact", head: true })
        .eq("status", "attended")
        .eq("payment_method", "credit")
        .gte("classes.starts_at", startUtcIso)
        .lte("classes.starts_at", endUtcIso),
    ]);

    if (expiringRes.error) console.error("reports expiring", expiringRes.error);
    if (creditsSoldRes.error) console.error("reports credits sold", creditsSoldRes.error);
    if (attendedCreditCountRes.error)
      console.error("reports credits used proxy", attendedCreditCountRes.error);

    let creditsSoldUnits = 0;
    for (const row of creditsSoldRes.data ?? []) {
      const n = Number((row as { credits_total?: number | null }).credits_total);
      creditsSoldUnits += Number.isFinite(n) ? n : 0;
    }

    const creditsExpiring30d = (expiringRes.data ?? []).reduce(
      (acc, r: { credits_remaining: number | null }) => acc + (Number(r.credits_remaining) || 0),
      0,
    );

    setState({
      loading: false,
      creditsSoldUnits,
      creditsUsedProxy: attendedCreditCountRes.count ?? 0,
      creditsExpiring30d,
    });
  }, [bounds]);

  useEffect(() => {
    void load();
  }, [load]);

  const creditsCompareData = useMemo(
    () => [
      { name: "Sold", value: state.creditsSoldUnits },
      { name: "Used", value: state.creditsUsedProxy },
    ],
    [state.creditsSoldUnits, state.creditsUsedProxy],
  );

  return (
    <div className="min-w-0">
      <PageHeader
        title="Reports"
        description={state.loading ? "Loading metrics…" : bounds.label}
        meta={
          <PeriodToggle
            mode={mode}
            customFrom={customFrom}
            customTo={customTo}
            onModeChange={setMode}
            onCustomFromChange={setCustomFrom}
            onCustomToChange={setCustomTo}
          />
        }
      />

      <div className="space-y-10">
        {/* Quick questions answered from live data (directors only) */}
        {/* Hidden until the Anthropic API key is added in Supabase; set to true to switch it on. */}
        {REPORT_ASSISTANT_ON && isDirector && <ReportAssistant />}

        {/* Section 1: Revenue & Sales (rebuilt — runs its own queries) */}
        <RevenueSection bounds={bounds} />

        {/* Section 2: Attendance & Occupancy (rebuilt — runs its own queries) */}
        <div>
          <SectionPeriodPicker period={attendancePeriod} title="Attendance & Occupancy period" />
          <AttendanceSection bounds={attendancePeriod.bounds} />
        </div>

        {/* Section 3: Members & Retention (rebuilt — runs its own queries) */}
        <div>
          <SectionPeriodPicker period={membersPeriod} title="Members & Retention period" />
          <MembersSection bounds={membersPeriod.bounds} />
        </div>

        {/* Everyone with an active Longkloof & Green Point pass (Seekers included), with CSV export */}
        <MultiStudioSection />

        {/* Section 4: Guides / Instructors (rebuilt — runs its own queries) */}
        <GuidesSection bounds={bounds} />

        {/* Section 5: Yoco Reconciliation */}
        <ReconciliationSection bounds={bounds} />

        {/* Credits: what members hold now, and what happened in the chosen period */}
        <CreditsSection />
      </div>
    </div>
  );
}
