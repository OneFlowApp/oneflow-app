import { useQuery } from "@tanstack/react-query";
import { Mail } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { formatClassDateTime, formatShortDateInZone } from "@/lib/timezone";
import { classTitle } from "@/lib/classTitle";

type InviteRow = {
  id: string;
  status: string;
  paid_by_inviter: boolean;
  invitee_id: string | null;
  invitee_email: string | null;
  invitee_name: string | null;
  invitee: { first_name: string | null } | { first_name: string | null }[] | null;
  classes:
    | {
        name: string | null;
        title_override?: string | null;
        class_type: string | null;
        starts_at: string;
      }
    | {
        name: string | null;
        title_override?: string | null;
        class_type: string | null;
        starts_at: string;
      }[]
    | null;
};

function one<T>(v: T | T[] | null | undefined): T | null {
  if (!v) return null;
  return Array.isArray(v) ? (v[0] ?? null) : v;
}

async function fetchInvitesSent(userId: string): Promise<InviteRow[]> {
  const { data, error } = await supabase
    .from("class_invites")
    .select(
      "id, status, paid_by_inviter, invitee_id, invitee_email, invitee_name, invitee:invitee_id(first_name), classes:class_id!inner(name, title_override, class_type, starts_at)",
    )
    .eq("inviter_id", userId)
    .neq("status", "cancelled")
    .gte("classes.starts_at", new Date().toISOString())
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) {
    console.error("invites sent", error);
    return [];
  }
  return (data ?? []) as InviteRow[];
}

/** What the inviter sees for each invite, in plain words. */
function statusLine(inv: InviteRow): { text: string; tone: "waiting" | "done" | "stopped" } {
  const name =
    one(inv.invitee)?.first_name?.trim() ||
    inv.invitee_name?.trim() ||
    inv.invitee_email ||
    "your friend";
  if (inv.status === "completed") return { text: `${name} is booked`, tone: "done" };
  if (inv.status === "declined") return { text: `${name} declined`, tone: "stopped" };
  if (inv.status === "pending_payment") return { text: "Payment not finished", tone: "stopped" };
  if (inv.paid_by_inviter) {
    return inv.invitee_id
      ? { text: `Paid · waiting for ${name} to accept`, tone: "waiting" }
      : {
          text: `Paid · waiting for ${name} to sign up with ${inv.invitee_email ?? "that email"}`,
          tone: "waiting",
        };
  }
  return inv.invitee_id
    ? { text: `Sent · waiting for ${name} to book`, tone: "waiting" }
    : { text: `Sent · waiting for ${name} to sign up and book`, tone: "waiting" };
}

export function InvitesSentSection({
  userId,
  timeZone,
}: {
  userId: string | undefined;
  timeZone: string;
}) {
  const { data: invites = [] } = useQuery({
    queryKey: ["invites-sent", userId],
    queryFn: () => fetchInvitesSent(userId!),
    enabled: Boolean(userId),
    staleTime: 30_000,
  });
  if (invites.length === 0) return null;

  return (
    <section className="space-y-3">
      <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
        Invites you sent
      </h2>
      {invites.map((inv) => {
        const cls = one(inv.classes);
        const line = statusLine(inv);
        return (
          <article key={inv.id} className="rounded-2xl border border-border bg-card p-4">
            <div className="flex items-start gap-3">
              <Mail className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              <div className="min-w-0">
                <h3 className="truncate font-display text-base font-semibold">
                  {(cls ? classTitle(cls) : "") || cls?.name || "Class"}
                </h3>
                {cls?.starts_at ? (
                  <p className="text-xs text-muted-foreground">
                    {formatShortDateInZone(new Date(cls.starts_at), timeZone)} ·{" "}
                    {formatClassDateTime(cls.starts_at, timeZone).time}
                  </p>
                ) : null}
                <p
                  className={
                    line.tone === "done"
                      ? "mt-1 text-xs font-semibold text-[#3d4f36]"
                      : line.tone === "stopped"
                        ? "mt-1 text-xs font-semibold text-destructive"
                        : "mt-1 text-xs font-semibold text-amber-800"
                  }
                >
                  {line.text}
                </p>
              </div>
            </div>
          </article>
        );
      })}
    </section>
  );
}
