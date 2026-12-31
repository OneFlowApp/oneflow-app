import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";

let cached: { late: number; noShow: number; windowHours: number } | null = null;

/** Free and comp classes: the cancellation policy applies in full (fees from Admin → Settings). */
export function FreeClassPolicyNote({ firstClass = false }: { firstClass?: boolean }) {
  const [fees, setFees] = useState(cached ?? { late: 100, noShow: 200, windowHours: 2 });

  useEffect(() => {
    if (cached) return;
    let alive = true;
    void (async () => {
      const { data } = await supabase
        .from("studio_settings")
        .select("key, value")
        .in("key", ["late_cancel_fee_zar", "no_show_fee_zar", "late_cancel_window_minutes"]);
      const get = (k: string, d: number) => {
        const n = Number(data?.find((r) => r.key === k)?.value);
        return Number.isFinite(n) && n >= 0 ? n : d;
      };
      cached = {
        late: get("late_cancel_fee_zar", 100),
        noShow: get("no_show_fee_zar", 200),
        windowHours: Math.round((get("late_cancel_window_minutes", 120) / 60) * 10) / 10,
      };
      if (alive) setFees(cached);
    })();
    return () => {
      alive = false;
    };
  }, []);

  return (
    <div className="mt-4 rounded-xl border border-[#e8923a]/50 bg-[#fff8f0] px-3 py-2.5 text-xs text-[#8a5a20]">
      <p className="font-semibold">This class is complimentary, but your spot is held for you.</p>
      {firstClass ? (
        <p className="mt-0.5 font-semibold">
          You only have one complimentary class. Once your booking is confirmed, it can&apos;t be
          used again if you cancel, so please make sure you can attend before you book. We&apos;d
          love to see you there.
        </p>
      ) : null}
      <p className="mt-0.5">
        Please honour your class time. Cancel more than {fees.windowHours} hours before{" "}
        {firstClass ? "and there's no fee" : "at no cost"}. A late cancellation is R{fees.late} and
        a no-show is R{fees.noShow}, payable before your next booking.
      </p>
    </div>
  );
}
