import { useEffect, useMemo, useState } from "react";
import { Check, Loader2, Search, User, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { pickNextUpcomingClassId } from "@/lib/checkInUpcoming";
import {
  bookingConfirmationEmailData,
  bookingConfirmationTemplateForClassType,
} from "@/lib/bookingConfirmationEmail";
import { isBookableClassCredit } from "@/lib/bookingCredits";
import { userCreditCoversClassType } from "@/lib/allowedClassTypes";
import { isBookableMember } from "@/lib/bookableMembers";
import { isUserCreditActiveNow, userCreditPillLabel } from "@/lib/activeUserCredits";
import { walkInCheckInToastMessage } from "@/lib/flowPoints";
import { LIABILITY_WAIVER } from "@/lib/liabilityWaiver";
import { supabase } from "@/lib/supabase";
import { formatStudioDateTime } from "@/lib/timezone";
import { edgeFunctionErrorMessage, supabaseErrorMessage } from "@/lib/supabaseErrors";
import { cn } from "@/lib/utils";
import { useAuth } from "@/contexts/auth";
import { AssignPackageDialog, type AssignPackageTarget } from "@/components/admin/AssignPackageDialog";
import { canSeeMemberPrivateDetails, effectiveRole } from "@/lib/roleAccess";

const SAGE = "#a3b693";
const SEARCH_DEBOUNCE_MS = 300;
const SEARCH_MIN_LEN = 2;

type WalkInMode = "existing" | "new";

type FutureClassRow = {
  id: string;
  name: string;
  starts_at: string;
  ends_at: string;
  class_type: string;
  guide_name: string | null;
  location: string | null;
};

type MemberHit = {
  id: string;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  phone: string | null;
  role: string | null;
  secondary_roles: string[] | null;
  waiver_accepted_at: string | null;
};

type CreditOption = {
  id: string;
  product_name: string | null;
  credits_remaining: number | null;
  is_unlimited: boolean | null;
  expires_at: string | null;
  allowed_class_types: string[] | null;
  category: string | null;
  mat_access?: boolean | null;
  towel_access?: boolean | null;
};

function formatClassOptionLabel(c: FutureClassRow): string {
  const when = formatStudioDateTime(c.starts_at, {
    weekday: "short",
    hour12: true,
  });
  const nowMs = Date.now();
  const start = new Date(c.starts_at).getTime();
  const end = c.ends_at ? new Date(c.ends_at).getTime() : start + 60 * 60 * 1000;
  const tag = end <= nowMs ? " · ended" : start <= nowMs ? " · started" : "";
  return `${c.name} · ${when}${tag}`;
}

function isValidEmail(v: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim());
}

/** Contact line under a member: email for Director/Management/Marketing, phone for everyone else. */
function memberContact(
  m: Pick<MemberHit, "email" | "phone">,
  showPrivate: boolean,
  empty: string,
): string {
  if (showPrivate) return m.email?.trim() || empty;
  return m.phone?.trim() || empty;
}

function memberName(m: Pick<MemberHit, "first_name" | "last_name">): string {
  return [m.first_name, m.last_name].filter(Boolean).join(" ").trim() || "Member";
}

function memberLabel(m: Pick<MemberHit, "first_name" | "last_name" | "email">): string {
  const name = `${m.first_name ?? ""} ${m.last_name ?? ""}`.trim();
  return name || m.email?.trim() || "Member";
}

function useDebouncedValue<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
  /** Check-in tablet: only today's classes (studio time). */
  todayOnly?: boolean;
  /** Opened from a class's booking page: that class is listed first and picked. */
  currentClassId?: string;
};

export function WalkInSheet({
  open,
  onOpenChange,
  onDone,
  todayOnly = false,
  currentClassId,
}: Props) {
  const { profile: viewer } = useAuth();
  // Only Director and Management can give a free class.
  const canComp = ["director", "management"].includes(effectiveRole(viewer) ?? "");
  const showPrivate = canSeeMemberPrivateDetails(viewer);
  const [mode, setMode] = useState<WalkInMode>("existing");

  const [memberQuery, setMemberQuery] = useState("");
  const debouncedMemberQuery = useDebouncedValue(memberQuery.trim(), SEARCH_DEBOUNCE_MS);
  const [memberHits, setMemberHits] = useState<MemberHit[]>([]);
  const [searchingMembers, setSearchingMembers] = useState(false);
  const [selectedMember, setSelectedMember] = useState<MemberHit | null>(null);

  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");

  const [classId, setClassId] = useState("");
  const [futureClasses, setFutureClasses] = useState<FutureClassRow[]>([]);
  const [loadingClasses, setLoadingClasses] = useState(false);

  const [credits, setCredits] = useState<CreditOption[]>([]);
  const [loadingCredits, setLoadingCredits] = useState(false);
  /** `"cash"` = comp / no credit; otherwise a user_credits id. */
  const [paymentChoice, setPaymentChoice] = useState<string>("unpaid");
  /** New person: checked in before paying. */
  const [newUnpaid, setNewUnpaid] = useState(true);

  const [waiverAgreed, setWaiverAgreed] = useState(false);
  const [saving, setSaving] = useState(false);

  /** After an unpaid check-in: take payment straight away (pass or this class only). */
  const [payStep, setPayStep] = useState<{
    bookingId: string;
    profileId: string;
    name: string;
    email: string | null;
  } | null>(null);
  const [payWhere, setPayWhere] = useState("Card at Longkloof desk");
  const [payAmount, setPayAmount] = useState("");
  const [paySaving, setPaySaving] = useState(false);
  const [assignFor, setAssignFor] = useState<AssignPackageTarget | null>(null);
  const canLoadPass = effectiveRole(viewer) !== "guide";

  const finishPayStep = (message?: string) => {
    if (message) toast.success(message);
    setPayStep(null);
    setPayAmount("");
    setAssignFor(null);
    onOpenChange(false);
    onDone();
  };

  const markClassPaid = async () => {
    if (!payStep) return;
    const amount = Number(payAmount.replace(",", ".").trim());
    if (!payAmount.trim() || !Number.isFinite(amount) || amount < 0) {
      toast.error("Enter the amount they paid, in rand.");
      return;
    }
    setPaySaving(true);
    const { error } = await supabase.rpc("mark_booking_paid", {
      p_booking_id: payStep.bookingId,
      p_paid_where: payWhere,
      p_amount: amount,
    });
    setPaySaving(false);
    if (error) {
      toast.error(supabaseErrorMessage(error, "Could not record the payment"));
      return;
    }
    finishPayStep(`${payStep.name} paid R${amount.toLocaleString("en-ZA")}`);
  };

  useEffect(() => {
    if (!open) return;
    setMode("existing");
    setMemberQuery("");
    setMemberHits([]);
    setSelectedMember(null);
    setFirstName("");
    setLastName("");
    setEmail("");
    setClassId("");
    setWaiverAgreed(false);
    setCredits([]);
    setPaymentChoice("unpaid");
    setNewUnpaid(true);
    setFutureClasses([]);

    void (async () => {
      setLoadingClasses(true);
      // Today's classes (including ones already finished) and upcoming ones. Earlier days are left out;
      // to add someone to an older class, open that class and use Walk-in there.
      const todayStart = new Date(
        `${new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Johannesburg" })}T00:00:00+02:00`,
      );
      const sinceIso = todayStart.toISOString();
      const { data: raw, error } = await supabase
        .from("classes")
        .select("id, name, starts_at, ends_at, class_type, guide_name, location")
        .eq("is_cancelled", false)
        .gte("starts_at", sinceIso)
        .order("starts_at")
        .limit(1000);
      const jhbDay = (iso: string) =>
        new Date(iso).toLocaleDateString("en-CA", { timeZone: "Africa/Johannesburg" });
      const todayKey = jhbDay(new Date().toISOString());
      const data = ((raw ?? []) as FutureClassRow[]).filter(
        (c) => !todayOnly || jhbDay(c.starts_at) === todayKey,
      );

      if (error) {
        console.error("walk-in: future classes load failed", error);
        toast.error(supabaseErrorMessage(error, "Could not load upcoming classes"));
        setFutureClasses([]);
        setLoadingClasses(false);
        return;
      }

      let rows = (data ?? []) as FutureClassRow[];
      // The class whose page you're on comes first (fetched if it's older than the list).
      if (currentClassId) {
        let current = rows.find((c) => c.id === currentClassId);
        if (!current) {
          const { data: one } = await supabase
            .from("classes")
            .select("id, name, starts_at, ends_at, class_type, guide_name, location")
            .eq("id", currentClassId)
            .maybeSingle();
          current = (one as FutureClassRow | null) ?? undefined;
        }
        if (current) rows = [current, ...rows.filter((c) => c.id !== currentClassId)];
      }
      setFutureClasses(rows);
      const defaultId =
        currentClassId && rows[0]?.id === currentClassId
          ? currentClassId
          : pickNextUpcomingClassId(rows);
      setClassId(defaultId ?? rows[0]?.id ?? "");
      setLoadingClasses(false);
    })();
  }, [open, todayOnly, currentClassId]);

  useEffect(() => {
    if (!open || mode !== "existing" || selectedMember) {
      setMemberHits([]);
      setSearchingMembers(false);
      return;
    }
    if (debouncedMemberQuery.length < SEARCH_MIN_LEN) {
      setMemberHits([]);
      setSearchingMembers(false);
      return;
    }

    let cancelled = false;
    void (async () => {
      setSearchingMembers(true);
      const pat = `%${debouncedMemberQuery}%`;
      const selectCols =
        "id, first_name, last_name, email, phone, role, secondary_roles, waiver_accepted_at";
      const [fnRes, lnRes, emRes] = await Promise.all([
        supabase.from("profiles").select(selectCols).ilike("first_name", pat).limit(12),
        supabase.from("profiles").select(selectCols).ilike("last_name", pat).limit(12),
        supabase.from("profiles").select(selectCols).ilike("email", pat).limit(12),
      ]);

      if (cancelled) return;

      if (fnRes.error || lnRes.error || emRes.error) {
        console.error("walk-in member search failed", fnRes.error ?? lnRes.error ?? emRes.error);
        toast.error("Could not search members");
        setMemberHits([]);
        setSearchingMembers(false);
        return;
      }

      const byId = new Map<string, MemberHit>();
      for (const raw of [...(fnRes.data ?? []), ...(lnRes.data ?? []), ...(emRes.data ?? [])]) {
        const row = raw as MemberHit;
        if (!isBookableMember(row)) continue;
        byId.set(row.id, row);
      }
      setMemberHits([...byId.values()].slice(0, 12));
      setSearchingMembers(false);
    })();

    return () => {
      cancelled = true;
    };
  }, [open, mode, selectedMember, debouncedMemberQuery]);

  const selectedClass = useMemo(
    () => futureClasses.find((c) => c.id === classId) ?? null,
    [futureClasses, classId],
  );

  useEffect(() => {
    if (!open || mode !== "existing" || !selectedMember?.id) {
      setCredits([]);
      setPaymentChoice("unpaid");
      return;
    }

    let cancelled = false;
    void (async () => {
      setLoadingCredits(true);
      const { data, error } = await supabase
        .from("user_credits")
        .select(
          "id, product_name, credits_remaining, is_unlimited, expires_at, allowed_class_types, category, mat_access, towel_access",
        )
        .eq("profile_id", selectedMember.id)
        .is("refunded_at", null);

      if (cancelled) return;

      if (error) {
        console.error("walk-in credits load failed", error);
        toast.error(supabaseErrorMessage(error, "Could not load member credits"));
        setCredits([]);
        setPaymentChoice("unpaid");
        setLoadingCredits(false);
        return;
      }

      const classType = selectedClass?.class_type ?? "";
      const nowMs = Date.now();
      const eligible = ((data ?? []) as CreditOption[]).filter((c) => {
        if (!isBookableClassCredit(c)) return false;
        if (!isUserCreditActiveNow(c, nowMs)) return false;
        if (
          classType &&
          !userCreditCoversClassType({
            category: c.category,
            allowed_class_types: c.allowed_class_types,
            classType,
          })
        ) {
          return false;
        }
        return true;
      });

      setCredits(eligible);
      setPaymentChoice(eligible[0]?.id ?? "cash");
      setLoadingCredits(false);
    })();

    return () => {
      cancelled = true;
    };
  }, [open, mode, selectedMember?.id, selectedClass?.class_type]);

  const needsWaiver =
    mode === "new" || (mode === "existing" && selectedMember && !selectedMember.waiver_accepted_at);

  const memberDetailsComplete = useMemo(() => {
    if (mode === "existing") return Boolean(selectedMember?.id);
    return firstName.trim().length > 0 && lastName.trim().length > 0 && isValidEmail(email);
  }, [mode, selectedMember, firstName, lastName, email]);

  const canCheckIn =
    memberDetailsComplete &&
    Boolean(classId) &&
    (!needsWaiver || waiverAgreed) &&
    !saving &&
    !loadingClasses &&
    futureClasses.length > 0 &&
    !(mode === "existing" && loadingCredits);

  const clearSelectedMember = () => {
    setSelectedMember(null);
    setMemberQuery("");
    setMemberHits([]);
    setCredits([]);
    setPaymentChoice("unpaid");
    setWaiverAgreed(false);
  };

  const submit = async () => {
    if (!classId) {
      toast.error("Choose a class.");
      return;
    }
    if (needsWaiver && !waiverAgreed) {
      toast.error("The member must agree to the waiver before check-in.");
      return;
    }

    const noCredit =
      paymentChoice === "cash" || paymentChoice === "unpaid" || paymentChoice === "dwk";
    const payment_method = noCredit ? "cash" : "credit";
    const credit_id = noCredit ? null : paymentChoice;
    const markUnpaid = mode === "existing" ? paymentChoice === "unpaid" : newUnpaid || !canComp;

    setSaving(true);

    try {
      let body: Record<string, unknown>;
      let displayName: string;
      let emailForConfirm: string | null = null;

      if (mode === "existing") {
        if (!selectedMember?.id) {
          toast.error("Select an existing member.");
          setSaving(false);
          return;
        }
        displayName = showPrivate ? memberLabel(selectedMember) : memberName(selectedMember);
        emailForConfirm = selectedMember.email?.trim() || null;
        body = {
          profile_id: selectedMember.id,
          class_id: classId,
          payment_method,
          credit_id,
        };
      } else {
        const fn = firstName.trim();
        const ln = lastName.trim();
        const em = email.trim().toLowerCase();
        if (!fn || !ln || !em) {
          toast.error("First name, last name, and email are required.");
          setSaving(false);
          return;
        }
        if (!isValidEmail(em)) {
          toast.error("Enter a valid email address.");
          setSaving(false);
          return;
        }
        displayName = `${fn} ${ln}`.trim();
        emailForConfirm = em;
        body = {
          first_name: fn,
          last_name: ln,
          email: em,
          class_id: classId,
          payment_method: "cash",
          credit_id: null,
        };
      }

      console.log("[walk-in] submit start", { mode, body });

      const { data, error: fnErr } = await supabase.functions.invoke("walk-in-checkin", {
        body,
      });

      if (fnErr) {
        console.error("[walk-in] error", fnErr, data);
        toast.error(await edgeFunctionErrorMessage(fnErr, data, "Walk-in check-in failed"));
        setSaving(false);
        return;
      }

      const result = data as {
        ok?: boolean;
        error?: string;
        role?: string;
        booking_id?: string;
        booked_only?: boolean;
      };

      if (!result?.ok) {
        console.error("[walk-in] error", result);
        toast.error(result.error ?? "Walk-in check-in failed");
        setSaving(false);
        return;
      }

      if (mode === "existing" && paymentChoice === "dwk" && result.booking_id) {
        const { error: dwkErr } = await supabase
          .from("bookings")
          .update({ paid_where: "De Waterkant pack" })
          .eq("id", result.booking_id);
        if (dwkErr)
          toast.error(
            supabaseErrorMessage(dwkErr, "Checked in, but could not note the De Waterkant pack"),
          );
      }

      if (markUnpaid && result.booking_id) {
        const { error: unpaidErr } = await supabase.rpc("set_booking_unpaid", {
          p_booking_id: result.booking_id,
        });
        if (unpaidErr) {
          toast.error(supabaseErrorMessage(unpaidErr, "Checked in, but could not mark as unpaid"));
        }
      }

      if (emailForConfirm && selectedClass?.starts_at) {
        await supabase.functions.invoke("send-email", {
          body: {
            to: emailForConfirm,
            template: bookingConfirmationTemplateForClassType(selectedClass.class_type),
            data: bookingConfirmationEmailData({
              className: selectedClass.name,
              startsAtIso: selectedClass.starts_at,
              guideName: selectedClass.guide_name,
              location: selectedClass.location,
              matAddon: false,
              towelAddon: false,
            }),
          },
        });
      }

      toast.success(
        result.booked_only
          ? `${displayName} is booked in. Check them in when they arrive.`
          : walkInCheckInToastMessage(displayName, result.role ?? "customer"),
      );
      setSaving(false);
      // Not paid yet: go straight to taking payment instead of leaving it for later.
      const paidProfileId = (data as { profile_id?: string }).profile_id ?? selectedMember?.id ?? null;
      if (markUnpaid && result.booking_id && paidProfileId) {
        setPayWhere("Card at Longkloof desk");
        setPayAmount("");
        setPayStep({ bookingId: result.booking_id, profileId: paidProfileId, name: displayName, email: emailForConfirm });
        return;
      }
      onOpenChange(false);
      onDone();
    } catch (err) {
      console.error("[walk-in] error", err);
      toast.error(supabaseErrorMessage(err, "Walk-in check-in failed"));
      setSaving(false);
    }
  };

  if (payStep) {
    return (
      <>
        <Sheet
          open={open && !assignFor}
          onOpenChange={(o) => {
            // Closing here leaves the class unpaid (red Unpaid tag on the roster).
            if (!o && !assignFor) finishPayStep(`${payStep.name} is marked Not paid yet`);
          }}
        >
          <SheetContent side="right" className="w-full max-w-md overflow-y-auto">
            <SheetHeader>
              <SheetTitle>Take payment</SheetTitle>
            </SheetHeader>
            <div className="mt-5 space-y-5">
              <p className="text-sm text-muted-foreground">
                {payStep.name} is in the class and hasn't paid yet. Take payment now.
              </p>

              {canLoadPass ? (
                <div className="rounded-xl border border-[#d4af37]/50 bg-[#d4af37]/10 p-3">
                  <p className="text-sm font-semibold">Buying a pass?</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Load it now. If it covers this class, the class comes off the pass and it's paid.
                  </p>
                  <Button
                    type="button"
                    className="mt-2 text-white hover:opacity-90"
                    style={{ backgroundColor: SAGE }}
                    onClick={() =>
                      setAssignFor({ profileId: payStep.profileId, displayName: payStep.name, email: payStep.email })
                    }
                  >
                    Load their pass
                  </Button>
                </div>
              ) : null}

              <div className="space-y-3 rounded-xl border border-border p-3">
                <p className="text-sm font-semibold">Paying for this class only</p>
                <div className="grid gap-2">
                  {["Card at Longkloof desk", "Cash at Longkloof desk", "EFT", "Paid at De Waterkant"].map((w) => (
                    <label
                      key={w}
                      className="flex cursor-pointer items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm"
                    >
                      <input type="radio" name="walkin-pay-where" checked={payWhere === w} onChange={() => setPayWhere(w)} />
                      {w}
                    </label>
                  ))}
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="walkin-pay-amount">Amount paid (R)</Label>
                  <Input
                    id="walkin-pay-amount"
                    inputMode="decimal"
                    value={payAmount}
                    onChange={(e) => setPayAmount(e.target.value)}
                    placeholder="e.g. 250"
                  />
                </div>
                <Button
                  type="button"
                  disabled={paySaving}
                  onClick={() => void markClassPaid()}
                  className="w-full gap-2 text-white hover:opacity-90"
                  style={{ backgroundColor: SAGE }}
                >
                  {paySaving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
                  Mark as paid
                </Button>
              </div>

              <button
                type="button"
                onClick={() => finishPayStep(`${payStep.name} is marked Not paid yet`)}
                className="text-xs text-muted-foreground underline"
              >
                They'll pay later (keep as Not paid yet)
              </button>
            </div>
          </SheetContent>
        </Sheet>
        {assignFor ? (
          <AssignPackageDialog
            open
            onOpenChange={(o) => {
              if (!o) setAssignFor(null);
            }}
            target={assignFor}
            canAssign={canLoadPass}
            includeAddons
            onAssigned={() => finishPayStep(`Pass loaded for ${payStep.name}`)}
          />
        ) : null}
      </>
    );
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full max-w-md overflow-y-auto">
        <SheetHeader>
          <SheetTitle>Walk-in check-in</SheetTitle>
        </SheetHeader>
        <div className="mt-6 space-y-4">
          <div className="grid grid-cols-2 gap-2 rounded-xl border border-border bg-muted/30 p-1">
            <button
              type="button"
              onClick={() => {
                setMode("existing");
                setWaiverAgreed(false);
              }}
              className={cn(
                "rounded-lg px-3 py-2 text-sm font-medium transition-colors",
                mode === "existing"
                  ? "bg-background text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              Existing member
            </button>
            <button
              type="button"
              onClick={() => {
                setMode("new");
                clearSelectedMember();
                setWaiverAgreed(false);
              }}
              className={cn(
                "rounded-lg px-3 py-2 text-sm font-medium transition-colors",
                mode === "new"
                  ? "bg-background text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              New person
            </button>
          </div>

          {mode === "existing" ? (
            <div className="space-y-3">
              {selectedMember ? (
                <div className="flex items-start justify-between gap-2 rounded-xl border border-border bg-card px-3 py-3">
                  <div className="min-w-0">
                    <p className="flex items-center gap-1.5 text-sm font-semibold">
                      <User className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                      {showPrivate ? memberLabel(selectedMember) : memberName(selectedMember)}
                    </p>
                    <p className="mt-0.5 truncate text-xs text-muted-foreground">
                      {memberContact(
                        selectedMember,
                        showPrivate,
                        showPrivate ? "No email on file" : "No phone on file",
                      )}
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-8 shrink-0 px-2"
                    onClick={clearSelectedMember}
                    aria-label="Clear selected member"
                  >
                    <X className="h-4 w-4" />
                  </Button>
                </div>
              ) : (
                <div className="grid gap-1.5">
                  <Label htmlFor="walkin-member-search">Search member</Label>
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      id="walkin-member-search"
                      value={memberQuery}
                      onChange={(e) => setMemberQuery(e.target.value)}
                      placeholder="Name or email…"
                      className="pl-9"
                      autoComplete="off"
                    />
                    {searchingMembers ? (
                      <Loader2 className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-muted-foreground" />
                    ) : null}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Type at least 2 characters. Includes secondary-role customers.
                  </p>
                  {debouncedMemberQuery.length >= SEARCH_MIN_LEN && !searchingMembers ? (
                    memberHits.length === 0 ? (
                      <p className="rounded-lg border border-dashed border-border px-3 py-3 text-xs text-muted-foreground">
                        No matching members. Switch to New person if this is a first-timer.
                      </p>
                    ) : (
                      <ul className="max-h-48 overflow-y-auto rounded-lg border border-border divide-y divide-border">
                        {memberHits.map((m) => (
                          <li key={m.id}>
                            <button
                              type="button"
                              className="flex w-full flex-col items-start gap-0.5 px-3 py-2.5 text-left text-sm hover:bg-muted/50"
                              onClick={() => {
                                setSelectedMember(m);
                                setMemberQuery("");
                                setMemberHits([]);
                                setWaiverAgreed(false);
                              }}
                            >
                              <span className="font-medium">
                                {showPrivate ? memberLabel(m) : memberName(m)}
                              </span>
                              <span className="text-xs text-muted-foreground">
                                {memberContact(m, showPrivate, "—")}
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    )
                  ) : null}
                </div>
              )}
            </div>
          ) : (
            <>
              <div className="grid gap-1.5">
                <Label htmlFor="walkin-fn">
                  First name <span className="text-destructive">*</span>
                </Label>
                <Input
                  id="walkin-fn"
                  autoComplete="given-name"
                  value={firstName}
                  onChange={(e) => setFirstName(e.target.value)}
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="walkin-ln">
                  Last name <span className="text-destructive">*</span>
                </Label>
                <Input
                  id="walkin-ln"
                  autoComplete="family-name"
                  value={lastName}
                  onChange={(e) => setLastName(e.target.value)}
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="walkin-email">
                  Email <span className="text-destructive">*</span>
                </Label>
                <Input
                  id="walkin-email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </div>
            </>
          )}

          <div className="grid gap-1.5">
            <Label>Class</Label>
            <Select value={classId} onValueChange={setClassId} disabled={loadingClasses}>
              <SelectTrigger>
                <SelectValue placeholder={loadingClasses ? "Loading classes…" : "Pick a class"} />
              </SelectTrigger>
              <SelectContent>
                {futureClasses.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {formatClassOptionLabel(c)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              {todayOnly
                ? "Today’s classes only. Defaults to the class running now or the next one."
                : "Today’s and upcoming classes. Defaults to the class you’re on, or the one running now."}
            </p>
          </div>

          {mode === "existing" && selectedMember ? (
            <div className="grid gap-1.5">
              <Label>Payment</Label>
              {loadingCredits ? (
                <p className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                  Loading credits…
                </p>
              ) : (
                <Select value={paymentChoice} onValueChange={setPaymentChoice}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {credits.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {userCreditPillLabel(c)}
                      </SelectItem>
                    ))}
                    <SelectItem value="unpaid">Not paid yet (mark unpaid)</SelectItem>
                    <SelectItem value="dwk">Pack at De Waterkant (Mindbody)</SelectItem>
                    {canComp ? <SelectItem value="cash">Comp (free, no pack)</SelectItem> : null}
                  </SelectContent>
                </Select>
              )}
              {!loadingCredits && credits.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  No eligible credits for this class — will check in as cash/comp.
                </p>
              ) : null}
            </div>
          ) : null}

          {mode === "new" ? (
            <p className="rounded-lg border border-border/70 bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
              New people have no pack yet, so they're marked Not paid yet. Load their pack and the
              class comes off it.
            </p>
          ) : null}

          {mode === "new" ? (
            <label className="flex cursor-pointer items-center gap-2 text-sm">
              <Checkbox
                checked={newUnpaid || !canComp}
                disabled={!canComp}
                onCheckedChange={(v) => setNewUnpaid(v === true)}
              />
              {canComp ? "Not paid yet (untick to give a free class)" : "Not paid yet"}
            </label>
          ) : null}

          {memberDetailsComplete && needsWaiver ? (
            <div className="space-y-3 rounded-xl border border-border/70 bg-muted/20 p-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                One Flow waiver
              </p>
              <div className="max-h-40 overflow-y-auto rounded-lg border border-border/60 bg-background px-3 py-2 text-xs leading-relaxed text-muted-foreground whitespace-pre-wrap">
                {LIABILITY_WAIVER}
              </div>
              <label className="flex cursor-pointer items-start gap-2 text-sm">
                <Checkbox
                  checked={waiverAgreed}
                  onCheckedChange={(v) => setWaiverAgreed(v === true)}
                  className="mt-0.5"
                />
                <span>Member has read and agrees to the waiver</span>
              </label>
            </div>
          ) : null}
        </div>
        <SheetFooter className="mt-6 flex-row justify-end gap-2">
          <SheetClose asChild>
            <Button type="button" variant="outline">
              Cancel
            </Button>
          </SheetClose>
          <Button
            type="button"
            disabled={!canCheckIn}
            onClick={() => void submit()}
            className="gap-2 text-white hover:opacity-90"
            style={{ backgroundColor: SAGE }}
          >
            {saving ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            ) : (
              <Check className="h-4 w-4 shrink-0" aria-hidden />
            )}
            Check in
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
