import { useCallback, useEffect, useState } from "react";
import { Check, Loader2, MessageCircle } from "lucide-react";
import { toast } from "sonner";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/contexts/auth";
import { hasRole } from "@/lib/roleAccess";
import { supabase } from "@/lib/supabase";
import { supabaseErrorMessage } from "@/lib/supabaseErrors";
import { whatsappDigits } from "@/lib/studioContact";
import {
  GROUP_HELP,
  GROUP_SCRIPT,
  sortGroupPeople,
  TZ,
  type GroupPerson,
} from "@/lib/salesTargets";
import { cn } from "@/lib/utils";

type Props = {
  month: string; // "2027-01-01"
  group: { group_key: string; label: string } | null;
  onClose: () => void;
  onChanged: () => void;
};

function daysAgo(iso: string) {
  const d = Math.floor((Date.now() - Date.parse(iso)) / 86400000);
  return d <= 0 ? "today" : d === 1 ? "1 day ago" : `${d} days ago`;
}

function shortDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: TZ,
  });
}

export function SalesGroupSheet({ month, group, onClose, onChanged }: Props) {
  const { user, profile } = useAuth();
  const isDirector = hasRole(profile, "director");
  const [people, setPeople] = useState<GroupPerson[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!group) return;
    setError(null);
    const { data, error: err } = await supabase.rpc("sales_target_group_people", {
      p_month: month,
      p_group: group.group_key,
    });
    if (err) {
      setError(supabaseErrorMessage(err, "Could not load this group"));
      return;
    }
    setPeople(sortGroupPeople((data ?? []) as GroupPerson[]));
  }, [month, group]);

  useEffect(() => {
    setPeople(null);
    void load();
  }, [load]);

  const toggle = async (p: GroupPerson) => {
    if (!group || !user) return;
    setBusy(p.profile_id);
    const res = p.contacted_at
      ? await supabase
          .from("sales_target_contacts")
          .delete()
          .eq("month", month)
          .eq("group_key", group.group_key)
          .eq("profile_id", p.profile_id)
      : await supabase.from("sales_target_contacts").insert({
          month,
          group_key: group.group_key,
          profile_id: p.profile_id,
          contacted_by: user.id,
        });
    setBusy(null);
    if (res.error) {
      toast.error(supabaseErrorMessage(res.error, "Could not save"));
      return;
    }
    await load();
    onChanged();
  };

  const subline = (p: GroupPerson) => {
    if (p.contacted_at) return `Contacted by ${p.contacted_by_name ?? "staff"}`;
    if (p.last_visit_at) return `Last visit ${daysAgo(p.last_visit_at)}`;
    if (group?.group_key === "new_signups" && p.signed_up_at)
      return `Signed up ${shortDate(p.signed_up_at)}`;
    return "Never booked";
  };

  return (
    <Sheet open={Boolean(group)} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-md">
        <SheetHeader className="border-b border-border px-5 py-4 text-left">
          <div className="flex items-baseline justify-between gap-3 pr-6">
            <SheetTitle className="font-display text-xl">{group?.label}</SheetTitle>
            {people ? (
              <span className="shrink-0 text-sm text-muted-foreground">
                {people.length} {people.length === 1 ? "person" : "people"}
              </span>
            ) : null}
          </div>
          {group ? (
            <>
              <p className="text-xs text-muted-foreground">{GROUP_HELP[group.group_key]}</p>
              <p className="mt-1 text-sm text-foreground">{GROUP_SCRIPT[group.group_key]}</p>
            </>
          ) : null}
        </SheetHeader>

        <div className="min-h-0 flex-1 overflow-y-auto px-5">
          {error ? (
            <p className="py-6 text-sm text-destructive">{error}</p>
          ) : !people ? (
            <div className="space-y-3 py-4">
              {[0, 1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-14 w-full rounded-xl" />
              ))}
            </div>
          ) : people.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              No one in this group this month.
            </p>
          ) : (
            <ul className="divide-y divide-border">
              {people.map((p) => {
                const wa = whatsappDigits(p.phone);
                const canUndo =
                  Boolean(p.contacted_at) && (isDirector || p.contacted_by === user?.id);
                return (
                  <li key={p.profile_id} className="flex items-center justify-between gap-3 py-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{p.full_name ?? "Member"}</p>
                      <p className="truncate text-xs text-muted-foreground">{subline(p)}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {p.bought_at ? (
                        <span
                          className={cn(
                            "rounded-lg border px-2.5 py-1.5 text-xs font-semibold",
                            p.counts
                              ? "border-[#c5d4b8] bg-[#f4f7f0] text-[#3d4f36]"
                              : "border-border text-muted-foreground",
                          )}
                        >
                          {p.counts
                            ? `Bought ${p.bought_name ?? "a package"}`
                            : "Bought on their own"}
                        </span>
                      ) : (
                        <>
                          {!p.contacted_at && wa ? (
                            <a
                              href={`https://wa.me/${wa}`}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs font-semibold hover:bg-muted"
                            >
                              <MessageCircle className="h-3.5 w-3.5" aria-hidden /> WhatsApp
                            </a>
                          ) : null}
                          <button
                            type="button"
                            disabled={
                              busy === p.profile_id || (Boolean(p.contacted_at) && !canUndo)
                            }
                            onClick={() => void toggle(p)}
                            className={cn(
                              "inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold",
                              p.contacted_at
                                ? "border-border bg-muted text-foreground"
                                : "border-border hover:bg-muted",
                            )}
                            aria-pressed={Boolean(p.contacted_at)}
                            title={canUndo ? "Tap to undo" : undefined}
                          >
                            {busy === p.profile_id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : p.contacted_at ? (
                              <Check className="h-3.5 w-3.5" aria-hidden />
                            ) : null}
                            Contacted
                          </button>
                        </>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
