import { useMemo, useState } from "react";
import { jhbPeriodBounds, type PeriodBounds } from "@/lib/reportsPeriod";
import { STUDIO_TIMEZONE, todayDateKey } from "@/lib/timezone";
import { cn } from "@/lib/utils";

/** First day the studio's data starts (used for "So far"). */
const DATA_START_KEY = "2026-05-01";

export type SectionPeriodMode = "week" | "month" | "3months" | "sofar" | "custom";

const OPTIONS: { value: SectionPeriodMode; label: string }[] = [
  { value: "week", label: "This week" },
  { value: "month", label: "This month" },
  { value: "3months", label: "Last 3 months" },
  { value: "sofar", label: "So far" },
  { value: "custom", label: "Dates" },
];

function addMonthsKey(key: string, months: number): string {
  const [y, m, d] = key.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + months, d));
  return dt.toISOString().slice(0, 10);
}

/** A period filter for one report section, separate from the page's period at the top. */
export function useSectionPeriod(initial: SectionPeriodMode = "month") {
  const today = useMemo(() => todayDateKey(STUDIO_TIMEZONE), []);
  const [mode, setMode] = useState<SectionPeriodMode>(initial);
  const [from, setFrom] = useState(addMonthsKey(today, -1));
  const [to, setTo] = useState(today);

  const bounds: PeriodBounds = useMemo(() => {
    if (mode === "week") return jhbPeriodBounds("weekly");
    if (mode === "month") return jhbPeriodBounds("monthly");
    if (mode === "3months")
      return { ...jhbPeriodBounds("custom", { fromDateKey: addMonthsKey(today, -3), toDateKey: today }), label: "Last 3 months" };
    if (mode === "sofar")
      return { ...jhbPeriodBounds("custom", { fromDateKey: DATA_START_KEY, toDateKey: today }), label: "So far (since May 2026)" };
    const a = from <= to ? from : to;
    const b = from <= to ? to : from;
    return jhbPeriodBounds("custom", { fromDateKey: a, toDateKey: b });
  }, [mode, from, to, today]);

  return { mode, setMode, from, setFrom, to, setTo, bounds };
}

export function SectionPeriodPicker({
  period,
  title,
}: {
  period: ReturnType<typeof useSectionPeriod>;
  title: string;
}) {
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-[#c5d4b8]/80 bg-[#f4f7f0]/80 px-3 py-2">
      <span className="mr-1 text-xs font-semibold text-[#3d4f36]">{title}:</span>
      {OPTIONS.map((o) => (
        <button
          key={o.value}
          type="button"
          onClick={() => period.setMode(o.value)}
          className={cn(
            "rounded-full px-3 py-1 text-xs font-semibold",
            period.mode === o.value ? "bg-[#a3b693] text-white" : "text-[#3d4f36] hover:bg-[#e8efe3]",
          )}
        >
          {o.label}
        </button>
      ))}
      {period.mode === "custom" ? (
        <span className="flex items-center gap-1 text-xs">
          <input
            type="date"
            value={period.from}
            onChange={(e) => period.setFrom(e.target.value)}
            className="rounded-md border border-border bg-background px-2 py-1"
          />
          to
          <input
            type="date"
            value={period.to}
            onChange={(e) => period.setTo(e.target.value)}
            className="rounded-md border border-border bg-background px-2 py-1"
          />
        </span>
      ) : null}
      <span className="ml-auto text-xs text-muted-foreground">{period.bounds.label}</span>
    </div>
  );
}
