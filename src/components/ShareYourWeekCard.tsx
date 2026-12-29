import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Share2 } from "lucide-react";
import { useAuth } from "@/contexts/auth";
import { useTimezone } from "@/hooks/use-timezone";
import { supabase } from "@/lib/supabase";
import type { ClassPracticeShareInput } from "@/lib/classPracticeShare";
import { PracticeShareComposerSheet } from "@/components/PracticeShareComposerSheet";

type WeekClass = { id: string; name: string; guide: string; startsAt: string };

/** Home: classes attended in the last 7 days, each with "Share your practice" (always there, no pop-up). */
export function ShareYourWeekCard() {
  const { user } = useAuth();
  const { timeZone, studioTimeZone } = useTimezone();
  const tz = timeZone ?? studioTimeZone;
  const [rows, setRows] = useState<WeekClass[]>([]);
  const [input, setInput] = useState<ClassPracticeShareInput | null>(null);

  useEffect(() => {
    if (!user?.id) return;
    let alive = true;
    void (async () => {
      const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
      const { data } = await supabase
        .from("bookings")
        .select("id, classes!inner ( name, starts_at, guide_name )")
        .eq("profile_id", user.id)
        .eq("status", "attended")
        .gte("classes.starts_at", since)
        .limit(20);
      if (!alive) return;
      const list: WeekClass[] = [];
      for (const r of (data ?? []) as Record<string, unknown>[]) {
        const c = (Array.isArray(r.classes) ? r.classes[0] : r.classes) as Record<
          string,
          unknown
        > | null;
        if (!c) continue;
        list.push({
          id: String(r.id),
          name: String(c.name ?? "Class"),
          guide: typeof c.guide_name === "string" ? c.guide_name : "",
          startsAt: String(c.starts_at ?? ""),
        });
      }
      list.sort((a, b) => b.startsAt.localeCompare(a.startsAt));
      setRows(list.slice(0, 4));
    })();
    return () => {
      alive = false;
    };
  }, [user?.id]);

  if (rows.length === 0) return null;

  const day = (iso: string) =>
    new Intl.DateTimeFormat("en-GB", {
      timeZone: tz,
      weekday: "short",
      day: "numeric",
      month: "short",
    }).format(new Date(iso));

  return (
    <section className="rounded-2xl border border-border bg-card px-5 py-4">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="font-display text-base font-bold">Your classes this week</h2>
        <Link
          to="/bookings"
          search={{ tab: "past" }}
          className="text-xs font-semibold text-[#3d4f36] underline-offset-2 hover:underline"
        >
          All past classes
        </Link>
      </div>
      <ul className="divide-y divide-border">
        {rows.map((r) => (
          <li key={r.id} className="flex items-center justify-between gap-3 py-2">
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold">{r.name}</p>
              <p className="text-xs text-muted-foreground">
                {day(r.startsAt)}
                {r.guide ? ` · ${r.guide}` : ""}
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                setInput({
                  className: r.name,
                  guideName: r.guide,
                  startsAt: new Date(r.startsAt),
                  timeZone: tz,
                })
              }
              className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-[#a3b693] px-3 py-1.5 text-xs font-semibold text-white"
            >
              <Share2 className="h-3.5 w-3.5" aria-hidden />
              Share your practice
            </button>
          </li>
        ))}
      </ul>
      <PracticeShareComposerSheet
        open={input !== null}
        onOpenChange={(open) => !open && setInput(null)}
        input={input}
      />
    </section>
  );
}
