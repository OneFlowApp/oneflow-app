import { createFileRoute } from "@tanstack/react-router";
import { ClassRosterSheet } from "@/components/admin/ClassRosterSheet";
import { ymdInTimeZone } from "@/lib/timezone";
import { IncompleteGuideDetails } from "@/components/admin/IncompleteGuideDetails";
import { effectiveRole } from "@/lib/roleAccess";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  CircleDollarSign,
  Filter,
  Loader2,
  Search,
  Send,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/admin/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { getUser, supabase } from "@/lib/supabase";
import { supabaseErrorMessage } from "@/lib/supabaseErrors";
import { cn } from "@/lib/utils";
import { BillToSection, GuideInvoiceDetailsCard } from "@/components/admin/GuideInvoiceDetails";
import {
  type BillTo,
  type GuideInvoiceDetails,
  EMPTY_DETAILS,
  invoiceHtml,
  invoiceNumberFor,
  loadBillTo,
  loadGuideDetails,
  missingDetails,
} from "@/lib/guideInvoice";
import {
  GuideRatesSection,
  ruleSummary,
  type GuideRateRule,
} from "@/components/admin/GuideRatesSection";

export const Route = createFileRoute("/admin/payouts")({
  head: () => ({ meta: [{ title: "Payouts — One Flow Admin" }] }),
  component: PayoutsPage,
});

const TZ = "Africa/Johannesburg";
const PAGE_SIZE = 20;

type Status = "pending" | "approved" | "paid";

type LineItem = {
  class_id?: string;
  class_name: string;
  class_type: string;
  starts_at: string;
  location: string | null;
  participants: number;
  capacity: number;
  rate_zar: number;
  /** Taught for free: listed on the invoice at R0. */
  free?: boolean;
  /** A complimentary (free) class on the schedule. */
  complimentary?: boolean;
  /** Nobody booked: whether the guide stayed or left (Empty classes). */
  empty_outcome?: "stayed" | "left" | null;
  /** The guide ticked this line as correct. */
  confirmed?: boolean;
  /** The rate their rate rules give for this class (null when no rule matches). */
  rule_rate_zar?: number | null;
  /** Guide's reason when they changed the rate from their set rate. */
  rate_reason?: string | null;
  /** Added by the guide under Events / Private (not a class on the schedule). */
  manual?: boolean;
};

type EventLine = { id: string; date: string; description: string; amount: string };

/** Which rate group a class falls in. */
function rateGroupFor(classType: string): GuideRateRule["class_group"] {
  if (classType === "reformer") return "reformer";
  if (classType === "wellzone") return "wellzone";
  if (classType === "sauna_journey") return "sauna_journey";
  if (classType === "event") return "event";
  return "mat";
}

/** The guide's rate for one class from their rules: most specific group first, then "All classes". */
function ruleRateFor(rules: GuideRateRule[], classType: string, people: number): number | null {
  const group = rateGroupFor(classType);
  const order: GuideRateRule["class_group"][] =
    group === "sauna_journey" ? ["sauna_journey", "wellzone", "all"] : [group, "all"];
  for (const g of order) {
    const hit = rules.find(
      (r) =>
        r.class_group === g &&
        people >= Number(r.min_attendance ?? 0) &&
        (r.max_attendance == null || people <= Number(r.max_attendance)),
    );
    if (hit) return Number(hit.rate_zar || 0);
  }
  return null;
}

type InvoiceRow = {
  id: string;
  guide_id: string;
  guideName: string;
  guideEmail: string;
  submitted_at: string;
  period_start: string | null;
  period_end: string | null;
  line_items: LineItem[];
  total_amount: number;
  status: Status;
  approved_at: string | null;
  paid_at: string | null;
  notes: string | null;
  rates_confirmed?: boolean;
  rates_comment?: string | null;
  invoice_number?: string | null;
  guide_details?: GuideInvoiceDetails | null;
  bill_to?: BillTo | null;
};

type Role = "director" | "management" | "guide" | "other";

function classifyRole(role: string | null | undefined): Role {
  const r = (role ?? "").toLowerCase();
  if (r === "director") return "director";
  if (r === "management") return "management";
  if (r === "guide") return "guide";
  return "other";
}

/** Submitted after the 27th of the month the pay cycle ends in. */
function isLateInvoice(i: { submitted_at: string; period_end: string | null }): boolean {
  if (!i.period_end || !i.submitted_at) return false;
  const due = new Date(`${i.period_end.slice(0, 8)}27T23:59:59+02:00`).getTime();
  return new Date(i.submitted_at).getTime() > due;
}

function formatRand(n: number): string {
  const x = Number(n) || 0;
  return `R${x.toLocaleString("en-ZA", { maximumFractionDigits: 0, minimumFractionDigits: 0 })}`;
}

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("en-ZA", {
    timeZone: TZ,
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function formatDay(iso: string): string {
  return new Date(iso).toLocaleDateString("en-ZA", {
    timeZone: TZ,
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

const STATUS_BADGE: Record<Status, string> = {
  pending: "bg-amber-100 text-amber-800",
  approved: "bg-blue-100 text-blue-800",
  paid: "bg-green-100 text-green-800",
};

function PayoutsPage() {
  const [role, setRole] = useState<Role>("other");
  const [me, setMe] = useState<string | null>(null);
  const [meName, setMeName] = useState<string>("");

  // Director side
  const [tab, setTab] = useState<string>("submitted");
  /** Also teaches (a guide role alongside another role): can submit their own invoice. */
  const [teaches, setTeaches] = useState(false);
  const [invoices, setInvoices] = useState<InvoiceRow[]>([]);
  const [loadingInvoices, setLoadingInvoices] = useState(true);
  const [q, setQ] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [guideFilter, setGuideFilter] = useState<string>("all");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [sort, setSort] = useState<"submitted_desc" | "guide_name_asc" | "amount_desc" | "status">(
    "submitted_desc",
  );
  const [page, setPage] = useState(1);
  const [detail, setDetail] = useState<InvoiceRow | null>(null);

  // Guide side
  const [guideClasses, setGuideClasses] = useState<LineItem[]>([]);
  const [rates, setRates] = useState<Record<string, string>>({});
  const [rateReasons, setRateReasons] = useState<Record<string, string>>({});
  /** Lines the guide has ticked as correct. */
  const [confirmedLines, setConfirmedLines] = useState<Record<string, boolean>>({});
  const [loadingClasses, setLoadingClasses] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [confirmSubmitOpen, setConfirmSubmitOpen] = useState(false);
  /** The guide's own rates (set by Directors), and their confirmation for this invoice. */
  const [myRates, setMyRates] = useState<GuideRateRule[]>([]);
  const [ratesConfirmed, setRatesConfirmed] = useState(false);
  const [ratesComment, setRatesComment] = useState("");
  /** The guide's invoicing / banking details, and the studio's "Billed to" details. */
  const [myDetails, setMyDetails] = useState<GuideInvoiceDetails>(EMPTY_DETAILS);
  const [billTo, setBillTo] = useState<BillTo | null>(null);
  /**
   * Pay cycle: the 26th of one month to the 25th of the next. Invoices are due by the 27th.
   * "current" is the cycle ending this month's 25th (or next month's, from the 28th);
   * "previous" is the one before.
   */
  const [period, setPeriod] = useState<"current" | "previous">("current");
  const periodRange = useMemo(() => {
    const today = ymdInTimeZone(new Date(), "Africa/Johannesburg");
    let y = Number(today.slice(0, 4));
    let m = Number(today.slice(5, 7));
    const day = Number(today.slice(8, 10));
    if (day >= 28) m += 1;
    if (period === "previous") m -= 1;
    const norm = (yy: number, mm: number) => {
      while (mm > 12) {
        mm -= 12;
        yy += 1;
      }
      while (mm < 1) {
        mm += 12;
        yy -= 1;
      }
      return [yy, mm] as const;
    };
    [y, m] = norm(y, m);
    const [py, pm] = norm(y, m - 1);
    const pad = (n: number) => String(n).padStart(2, "0");
    const start = `${py}-${pad(pm)}-26`;
    const end = `${y}-${pad(m)}-25`;
    const nextStart = `${y}-${pad(m)}-26`;
    const due = `${y}-${pad(m)}-27`;
    const fmt = (d: string) =>
      new Date(`${d}T12:00:00Z`).toLocaleDateString("en-ZA", { day: "numeric", month: "short" });
    return {
      start,
      end,
      nextStart,
      due,
      label: `${fmt(start)} – ${fmt(end)}`,
      dueLabel: new Date(`${due}T12:00:00Z`).toLocaleDateString("en-ZA", {
        day: "numeric",
        month: "long",
      }),
      overdue: today > due,
      open: today <= end,
    };
  }, [period]);

  useEffect(() => {
    void (async () => {
      const user = await getUser();
      if (!user) return;
      setMe(user.id);
      const { data } = await supabase
        .from("profiles")
        .select("role, secondary_roles, first_name, last_name")
        .eq("id", user.id)
        .maybeSingle();
      const rec = data as {
        role?: string;
        secondary_roles?: string[] | null;
        first_name?: string;
        last_name?: string;
      } | null;
      // Directors see every invoice. Anyone else who teaches (even with another role) sees their own.
      const roleSet = new Set(
        [rec?.role, ...(rec?.secondary_roles ?? [])].map((x) => String(x ?? "").toLowerCase()),
      );
      setRole(
        roleSet.has("director")
          ? "director"
          : roleSet.has("guide")
            ? "guide"
            : classifyRole(
                effectiveRole({
                  role: rec?.role ?? null,
                  secondary_roles: rec?.secondary_roles ?? null,
                }),
              ),
      );
      setMeName(`${rec?.first_name ?? ""} ${rec?.last_name ?? ""}`.trim() || "Guide");
      setTeaches(roleSet.has("guide"));
    })();
  }, []);

  // Payouts: only Directors approve and pay (matches the database rule).
  const isAdmin = role === "director";
  const isGuide = role === "guide";

  // Load invoices (admin or guide-self).
  const loadInvoices = useCallback(async () => {
    setLoadingInvoices(true);
    const query = supabase
      .from("guide_invoices")
      .select(
        "id, guide_id, submitted_at, period_start, period_end, line_items, total_amount, status, approved_at, paid_at, notes, rates_confirmed, rates_comment, invoice_number, guide_details, bill_to, guide:guide_id(first_name, last_name, email)",
      )
      .order("submitted_at", { ascending: false })
      .limit(500);
    const { data, error } = await query;
    if (error) {
      console.error(error);
      toast.error(supabaseErrorMessage(error, "Could not load invoices"));
      setInvoices([]);
      setLoadingInvoices(false);
      return;
    }
    const rows: InvoiceRow[] = (data ?? []).map((raw: Record<string, unknown>) => {
      const p = (Array.isArray(raw.guide) ? raw.guide[0] : raw.guide) as {
        first_name?: string;
        last_name?: string;
        email?: string;
      } | null;
      const li: LineItem[] = Array.isArray(raw.line_items) ? (raw.line_items as LineItem[]) : [];
      return {
        id: String(raw.id),
        guide_id: String(raw.guide_id),
        guideName: `${p?.first_name ?? ""} ${p?.last_name ?? ""}`.toString().trim() || "Guide",
        guideEmail: p?.email ?? "",
        submitted_at: String(raw.submitted_at ?? ""),
        period_start: (raw.period_start as string | null) ?? null,
        period_end: (raw.period_end as string | null) ?? null,
        line_items: li,
        total_amount: Number(raw.total_amount ?? 0),
        status: (String(raw.status ?? "pending") as Status) || "pending",
        approved_at: (raw.approved_at as string | null) ?? null,
        paid_at: (raw.paid_at as string | null) ?? null,
        notes: (raw.notes as string | null) ?? null,
        rates_confirmed: raw.rates_confirmed === true,
        rates_comment: (raw.rates_comment as string | null) ?? null,
      };
    });
    setInvoices(rows);
    setLoadingInvoices(false);
  }, []);

  useEffect(() => {
    if (role === "other") return;
    void loadInvoices();
  }, [loadInvoices, role]);

  // Load guide's taught classes for the current 30-day window.
  const loadGuideClasses = useCallback(async () => {
    if (!me) return;
    setLoadingClasses(true);
    const fromIso = new Date(`${periodRange.start}T00:00:00+02:00`).toISOString();
    const toIso = new Date(
      Math.min(new Date(`${periodRange.nextStart}T00:00:00+02:00`).getTime(), Date.now()),
    ).toISOString();
    // classes.guide_id points at the guides table, not at the profile, so find this person's guide
    // row(s) first. Matching by name alone missed classes whose name was typed differently
    // (Stella Susan's classes said "Stella Susan Duvenage").
    const { data: guideRows } = await supabase.from("guides").select("id").eq("profile_id", me);
    const guideIds = ((guideRows ?? []) as { id: string }[]).map((g) => g.id);
    const matchGuide = [
      ...guideIds.map((id) => `guide_id.eq.${id}`),
      `guide_name.ilike.${meName}`,
    ].join(",");
    const { data: classRows, error } = await supabase
      .from("classes")
      .select(
        "id, name, class_type, starts_at, location, capacity, booked_count, guide_id, is_free, class_types(is_free_intro)",
      )
      .gte("starts_at", fromIso)
      .lt("starts_at", toIso)
      .eq("is_cancelled", false)
      .or(matchGuide)
      .order("starts_at", { ascending: false });
    // Empty classes: shown with "Stayed" or "Left"; ones the guide left are greyed out and can't be claimed.
    const ids = (classRows ?? []).map((c: Record<string, unknown>) => String(c.id));
    const { data: emptyRows } = ids.length
      ? await supabase.from("empty_class_checkins").select("class_id, outcome").in("class_id", ids)
      : { data: [] };
    const outcomeById = new Map(
      ((emptyRows ?? []) as { class_id: string; outcome: "stayed" | "left" }[]).map((r) => [
        r.class_id,
        r.outcome,
      ]),
    );
    const leftIds = new Set<string>();
    // Classes already on one of their invoices (not rejected) can't be invoiced twice.
    const { data: myInvoices } = await supabase
      .from("guide_invoices")
      .select("line_items, status")
      .eq("guide_id", me);
    for (const inv of (myInvoices ?? []) as {
      line_items: LineItem[] | null;
      status: string | null;
    }[]) {
      if (inv.status === "rejected") continue;
      for (const li of inv.line_items ?? []) if (li.class_id) leftIds.add(li.class_id);
    }
    setLoadingClasses(false);
    if (error) {
      console.error(error);
      toast.error(supabaseErrorMessage(error, "Could not load classes"));
      return;
    }
    const items: LineItem[] = (classRows ?? [])
      .filter((c: Record<string, unknown>) => !leftIds.has(String(c.id)))
      .map((c: Record<string, unknown>) => ({
        class_id: String(c.id),
        class_name: String(c.name ?? ""),
        class_type: String(c.class_type ?? ""),
        starts_at: String(c.starts_at ?? ""),
        location: (c.location as string | null) ?? null,
        participants: Number(c.booked_count ?? 0),
        capacity: Number(c.capacity ?? 0),
        rate_zar: 0,
        // Free if ticked Free on the schedule, or its class type is free (e.g. Yoga: Beginners).
        complimentary:
          c.is_free === true ||
          (() => {
            const t = c.class_types as
              | { is_free_intro?: boolean | null }
              | { is_free_intro?: boolean | null }[]
              | null;
            const row = Array.isArray(t) ? t[0] : t;
            return row?.is_free_intro === true;
          })(),
        empty_outcome: outcomeById.get(String(c.id)) ?? null,
      }));
    setGuideClasses(items);
  }, [me, meName, periodRange]);

  useEffect(() => {
    if (isGuide || teaches) void loadGuideClasses();
  }, [isGuide, teaches, loadGuideClasses]);

  useEffect(() => {
    if (!me || !(isGuide || teaches)) return;
    void supabase
      .from("guide_rates")
      .select("*")
      .eq("guide_profile_id", me)
      .order("sort_order")
      .then(({ data }) => setMyRates((data ?? []) as GuideRateRule[]));
  }, [me, isGuide, teaches]);

  useEffect(() => {
    if (!me || !(isGuide || teaches)) return;
    void loadGuideDetails(me).then(setMyDetails);
    void loadBillTo().then(setBillTo);
  }, [me, isGuide, teaches]);
  const detailsMissing = missingDetails(myDetails);

  // Fill each class's rate from the guide's rate rules. Nothing is ticked until the guide confirms.
  useEffect(() => {
    const next: Record<string, string> = {};
    for (const it of guideClasses) {
      const r = ruleRateFor(myRates, it.class_type, it.participants);
      next[it.class_id ?? ""] = r == null ? "" : String(r);
    }
    setRates(next);
    setRateReasons({});
    setConfirmedLines({});
  }, [guideClasses, myRates]);

  const payableIds = useMemo(
    () => guideClasses.filter((it) => it.empty_outcome !== "left").map((it) => it.class_id ?? ""),
    [guideClasses],
  );
  const allLinesConfirmed = payableIds.length > 0 && payableIds.every((id) => confirmedLines[id]);

  const guideSplit = useMemo(() => {
    const studio: LineItem[] = [];
    const wellzone: LineItem[] = [];
    for (const it of guideClasses) {
      if (it.class_type === "wellzone" || it.class_type === "sauna_journey") wellzone.push(it);
      else studio.push(it);
    }
    return { studio, wellzone };
  }, [guideClasses]);

  // Events / private sessions the guide adds by hand.
  const [eventLines, setEventLines] = useState<EventLine[]>([]);
  const guideTotal = useMemo(() => {
    const classes = guideClasses.reduce((sum, it) => {
      const r = Number(rates[it.class_id ?? ""] || 0);
      return sum + (Number.isFinite(r) ? r : 0);
    }, 0);
    const events = eventLines.reduce((sum, e) => {
      const r = Number(e.amount.replace(",", ".") || 0);
      return sum + (Number.isFinite(r) ? r : 0);
    }, 0);
    return classes + events;
  }, [guideClasses, rates, eventLines]);

  /** Email the guide a copy of their invoice, with Longkloof's details as "Billed to". */
  const [sendingCopy, setSendingCopy] = useState(false);
  const sendCopy = async (inv: InvoiceRow) => {
    if (!me) return;
    setSendingCopy(true);
    const from = inv.guide_details ?? myDetails;
    const to = inv.bill_to ?? billTo ?? (await loadBillTo());
    const number = inv.invoice_number || invoiceNumberFor(inv.id, inv.period_end);
    const html = invoiceHtml({
      number,
      submittedAt: inv.submitted_at,
      periodStart: inv.period_start,
      periodEnd: inv.period_end,
      lines: inv.line_items,
      total: inv.total_amount,
      from,
      billTo: to,
    });
    const { error } = await supabase.functions.invoke("send-email", {
      body: {
        to_profile_id: me,
        template: "marketing",
        data: {
          subject: `Your One Flow invoice ${number} — ${formatRand(inv.total_amount)}`,
          body_html: html,
        },
      },
    });
    setSendingCopy(false);
    if (error) toast.error("Could not send the copy. Please try again");
    else toast.success("A copy is on its way to your email");
  };

  const submitGuideInvoice = async () => {
    setSubmitting(true);
    try {
      const lineItems = guideClasses
        .map((it) => {
          const v = rates[it.class_id ?? ""] ?? "";
          const rule = ruleRateFor(myRates, it.class_type, it.participants);
          const base = {
            ...it,
            confirmed: !!confirmedLines[it.class_id ?? ""],
            rule_rate_zar: rule,
            rate_reason: rateDiffersFromRule(v, myRates, it)
              ? (rateReasons[it.class_id ?? ""] ?? "").trim()
              : null,
          };
          return v === "free"
            ? { ...base, rate_zar: 0, free: true }
            : { ...base, rate_zar: Number(v || 0), free: false };
        })
        .filter((it) => it.empty_outcome !== "left" && (it.free || it.rate_zar > 0));
      const filledEvents = eventLines.filter(
        (e) => e.description.trim() || e.amount.trim() || e.date,
      );
      if (
        filledEvents.some(
          (e) => !e.date || !e.description.trim() || !(Number(e.amount.replace(",", ".")) > 0),
        )
      ) {
        toast.error("Each event / private session needs a date, what it was and an amount");
        setSubmitting(false);
        return;
      }
      for (const e of filledEvents) {
        lineItems.push({
          class_name: e.description.trim(),
          class_type: "event_private",
          starts_at: `${e.date}T12:00:00+02:00`,
          location: null,
          participants: 0,
          capacity: 0,
          rate_zar: Number(e.amount.replace(",", ".")),
          free: false,
          confirmed: true,
          rule_rate_zar: null,
          rate_reason: null,
          manual: true,
        });
      }
      if (lineItems.some((it) => it.rate_reason === "")) {
        toast.error("You changed a rate. Please write the reason under that class");
        setSubmitting(false);
        return;
      }
      if (lineItems.length === 0) {
        toast.error("Add a rate, or mark Free, for at least one class");
        setSubmitting(false);
        return;
      }
      if (detailsMissing.length > 0) {
        toast.error("Please add your invoicing details first");
        setSubmitting(false);
        return;
      }
      if (!allLinesConfirmed) {
        toast.error("Please tick Confirmed on every class first");
        setSubmitting(false);
        return;
      }
      if (!ratesConfirmed) {
        toast.error("Please tick to confirm your rates first");
        setSubmitting(false);
        return;
      }
      const total = lineItems.reduce((s, it) => s + it.rate_zar, 0);
      const newId = crypto.randomUUID();
      const periodStart = new Date(`${periodRange.start}T12:00:00Z`);
      const periodEnd = new Date(`${periodRange.end}T12:00:00Z`);
      const invoiceRow = {
        id: newId,
        invoice_number: invoiceNumberFor(newId, periodEnd.toISOString().slice(0, 10)),
        guide_id: me,
        line_items: lineItems,
        total_amount: total,
        period_start: periodStart.toISOString().slice(0, 10),
        period_end: periodEnd.toISOString().slice(0, 10),
        status: "pending",
        rates_confirmed: ratesConfirmed,
        rates_comment: ratesComment.trim() || null,
        rates_snapshot: myRates,
        guide_details: myDetails,
        bill_to: billTo,
      };
      // On a weak phone signal the request can drop. The id is made here, so check whether it
      // saved before trying once more: never two copies of the same invoice.
      const insertOnce = () =>
        supabase.from("guide_invoices").insert(invoiceRow).select("id").maybeSingle();
      let { data: inserted, error } = await insertOnce();
      if (error && /failed to fetch|network|load failed/i.test(String(error.message ?? ""))) {
        await new Promise((r) => setTimeout(r, 2000));
        const { data: saved } = await supabase
          .from("guide_invoices")
          .select("id")
          .eq("id", newId)
          .maybeSingle();
        if (saved) {
          inserted = saved;
          error = null;
        } else {
          ({ data: inserted, error } = await insertOnce());
        }
      }
      if (error) {
        if (/failed to fetch|network|load failed/i.test(String(error.message ?? ""))) {
          throw new Error(
            "Your connection dropped and the invoice wasn't sent. Check your signal or Wi-Fi and tap Submit again.",
          );
        }
        throw error;
      }

      // Email full invoice breakdown to deeds@oneflow.co.za.
      const breakdown = lineItems
        .map(
          (it) =>
            `<li>${formatDay(it.starts_at)} — ${it.class_name} (${it.class_type}) — ${it.free ? "Free" : `R${it.rate_zar}`}</li>`,
        )
        .join("");
      await supabase.functions.invoke("send-email", {
        body: {
          to: "deeds@oneflow.co.za",
          template: "marketing",
          data: {
            subject: `Guide invoice — ${meName} — ${formatRand(total)}`,
            body_html: `
              <p>Guide ${meName} has submitted an invoice.</p>
              <p>Period: ${formatDay(periodStart.toISOString())} – ${formatDay(periodEnd.toISOString())}</p>
              <p><strong>Total: ${formatRand(total)}</strong></p>
              <ul>${breakdown}</ul>
              <p>Invoice ID: ${(inserted as { id?: string } | null)?.id ?? ""}</p>
            `,
          },
        },
      });

      toast.success("Invoice submitted");
      setConfirmSubmitOpen(false);
      setRates({});
      setEventLines([]);
      await loadInvoices();
      await loadGuideClasses();
    } catch (e: unknown) {
      console.error("payout submit failed", e);
      toast.error(supabaseErrorMessage(e, "Submit failed — please try again"));
    } finally {
      setSubmitting(false);
    }
  };

  const guideOptions = useMemo(() => {
    const set = new Map<string, string>();
    for (const i of invoices) set.set(i.guide_id, i.guideName);
    return [...set.entries()]
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [invoices]);

  const filteredInvoices = useMemo(() => {
    const ql = q.trim().toLowerCase();
    let out = invoices.filter((i) => {
      if (ql && !i.guideName.toLowerCase().includes(ql)) return false;
      if (statusFilter !== "all" && i.status !== statusFilter) return false;
      if (guideFilter !== "all" && i.guide_id !== guideFilter) return false;
      if (dateFrom && i.submitted_at < new Date(dateFrom).toISOString()) return false;
      if (dateTo) {
        const end = new Date(dateTo);
        end.setHours(23, 59, 59, 999);
        if (i.submitted_at > end.toISOString()) return false;
      }
      return true;
    });
    out = [...out].sort((a, b) => {
      switch (sort) {
        case "guide_name_asc":
          return (
            a.guideName.localeCompare(b.guideName) || b.submitted_at.localeCompare(a.submitted_at)
          );
        case "amount_desc":
          return b.total_amount - a.total_amount || b.submitted_at.localeCompare(a.submitted_at);
        case "status": {
          const sr = a.status.localeCompare(b.status);
          if (sr !== 0) return sr;
          return b.submitted_at.localeCompare(a.submitted_at);
        }
        case "submitted_desc":
        default:
          return b.submitted_at.localeCompare(a.submitted_at);
      }
    });
    return out;
  }, [invoices, q, statusFilter, guideFilter, dateFrom, dateTo, sort]);

  const adminInvoiceFilterCount =
    (q.trim() ? 1 : 0) +
    (statusFilter !== "all" ? 1 : 0) +
    (guideFilter !== "all" ? 1 : 0) +
    (dateFrom ? 1 : 0) +
    (dateTo ? 1 : 0);

  const clearAdminInvoiceFilters = () => {
    setQ("");
    setStatusFilter("all");
    setGuideFilter("all");
    setDateFrom("");
    setDateTo("");
  };

  useEffect(() => {
    setPage(1);
  }, [q, statusFilter, guideFilter, dateFrom, dateTo, sort]);

  const pageCount = Math.max(1, Math.ceil(filteredInvoices.length / PAGE_SIZE));
  const pageRows = filteredInvoices.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const setStatus = async (inv: InvoiceRow, next: Status) => {
    const user = await getUser();
    const patch: Record<string, unknown> = { status: next };
    if (next === "approved") {
      patch.approved_by = user?.id ?? null;
      patch.approved_at = new Date().toISOString();
      // Classes marked "Teacher left" are taken off before approving, even if they were marked
      // after the guide submitted.
      const left = await fetchLeftClassIds(inv.line_items ?? []);
      if (left.size > 0) {
        const kept = (inv.line_items ?? []).filter((l) => !l.class_id || !left.has(l.class_id));
        patch.line_items = kept;
        patch.total_amount = kept.reduce(
          (sum, l) => sum + (l.free ? 0 : Number(l.rate_zar || 0)),
          0,
        );
        toast.message(
          `${left.size} "Teacher left" class${left.size === 1 ? "" : "es"} taken off. New total ${formatRand(Number(patch.total_amount))}.`,
        );
      }
    }
    if (next === "paid") {
      patch.paid_at = new Date().toISOString();
    }
    const { error } = await supabase.from("guide_invoices").update(patch).eq("id", inv.id);
    if (error) {
      console.error("payout operation failed", error);
      toast.error(supabaseErrorMessage(error, "Operation failed — please try again"));
      return;
    }
    toast.success(`Invoice marked ${next}`);
    await loadInvoices();
    if (detail && detail.id === inv.id) {
      setDetail({ ...inv, ...patch, status: next });
    }
  };

  if (role === "other") {
    return (
      <div>
        <PageHeader title="Payouts" />
        <p className="text-sm text-muted-foreground">You don't have access to payouts.</p>
      </div>
    );
  }

  // The invoice screen for anyone who teaches (also shown to directors who teach, as "My invoice").
  const guideView = (
    <div>
      <PageHeader
        title="Submit invoice"
        description={`Hi ${meName}, add your rate for each class you taught ${periodRange.label}. Due by ${periodRange.dueLabel}.`}
        actions={
          <Button
            type="button"
            onClick={() => setConfirmSubmitOpen(true)}
            disabled={
              submitting ||
              !ratesConfirmed ||
              !allLinesConfirmed ||
              detailsMissing.length > 0 ||
              (guideTotal <= 0 && !Object.values(rates).includes("free"))
            }
            className="gap-2 bg-[#a3b693] text-white hover:bg-[#8fa67d]"
          >
            {submitting ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Send className="h-4 w-4" />
            )}
            Submit invoice ({formatRand(guideTotal)})
          </Button>
        }
      />

      {me ? (
        <GuideInvoiceDetailsCard profileId={me} details={myDetails} onSaved={setMyDetails} />
      ) : null}

      <section className="mb-4 rounded-2xl border border-border bg-card p-4">
        <h4 className="font-display text-base font-semibold">Your rates</h4>
        {myRates.length === 0 ? (
          <p className="mt-1 text-sm text-muted-foreground">
            No rates have been set for you yet. Add a comment below if you&apos;d like the studio to
            set them.
          </p>
        ) : (
          <ul className="mt-2 space-y-1 text-sm">
            {myRates.map((r) => (
              <li key={r.id ?? `${r.class_group}-${r.min_attendance}`}>
                {ruleSummary(r)}
                {r.note ? <span className="text-muted-foreground"> · {r.note}</span> : null}
              </li>
            ))}
          </ul>
        )}
        <label className="mt-3 flex cursor-pointer items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 accent-[#5f7a52]"
            checked={ratesConfirmed}
            onChange={(e) => setRatesConfirmed(e.target.checked)}
          />
          <span className="font-medium">
            {myRates.length === 0
              ? "I've read this and added a comment if needed"
              : "I confirm these are my rates"}
          </span>
        </label>
        <textarea
          value={ratesComment}
          onChange={(e) => setRatesComment(e.target.value)}
          rows={2}
          maxLength={500}
          placeholder="Comment (optional), e.g. my Reformer rate changed in November"
          className="mt-2 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
        />
      </section>

      <div className="mb-4 flex flex-wrap gap-2" role="tablist" aria-label="Invoice month">
        {(["previous", "current"] as const).map((p) => (
          <button
            key={p}
            type="button"
            role="tab"
            aria-selected={period === p}
            onClick={() => setPeriod(p)}
            className={
              period === p
                ? "rounded-full border border-[#5f7a52] bg-[#5f7a52] px-4 py-1.5 text-sm font-semibold text-white"
                : "rounded-full border border-border bg-card px-4 py-1.5 text-sm font-semibold"
            }
          >
            {p === "previous" ? "Previous cycle" : "This cycle"}
          </button>
        ))}
      </div>
      <p
        className={
          periodRange.overdue
            ? "mb-4 rounded-xl border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
            : "mb-4 rounded-xl border border-[#d4af37]/50 bg-[#d4af37]/10 px-3 py-2 text-sm"
        }
      >
        {periodRange.label} ·{" "}
        {periodRange.overdue
          ? `Was due by ${periodRange.dueLabel}. Submit as soon as you can.`
          : periodRange.open
            ? `This cycle is still running. Submit on the 26th or 27th, by ${periodRange.dueLabel}.`
            : `Submit by ${periodRange.dueLabel}.`}
      </p>

      {loadingClasses ? (
        <div className="space-y-3">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-24 w-full rounded-2xl" />
          ))}
        </div>
      ) : guideClasses.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-border bg-card py-16 text-center">
          <CircleDollarSign className="h-10 w-10 text-muted-foreground" strokeWidth={1.5} />
          <p className="text-sm text-muted-foreground">
            No classes to invoice for {periodRange.label}. Classes already on an invoice aren&apos;t
            listed again.
          </p>
          <div className="w-full px-4 text-left">
            <EventsPrivateSection lines={eventLines} setLines={setEventLines} />
          </div>
        </div>
      ) : (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-4 py-3 text-sm">
            <span className="text-muted-foreground">
              Rates are filled in from your rates. Check each one and tick Confirmed.{" "}
              <span className="font-semibold text-foreground">
                {payableIds.filter((id) => confirmedLines[id]).length} of {payableIds.length}{" "}
                confirmed
              </span>
            </span>
            <button
              type="button"
              onClick={() =>
                setConfirmedLines(
                  allLinesConfirmed ? {} : Object.fromEntries(payableIds.map((id) => [id, true])),
                )
              }
              className="rounded-full border border-[#5f7a52] px-3 py-1.5 text-xs font-semibold text-[#3d4f36]"
            >
              {allLinesConfirmed ? "Untick all" : "Confirm all"}
            </button>
          </div>
          <ClassRateGroup
            title="Studio classes"
            items={guideSplit.studio}
            rates={rates}
            myRates={myRates}
            confirmed={confirmedLines}
            setRate={(id, v) => {
              setRates((r) => ({ ...r, [id]: v }));
              setConfirmedLines((c) => ({ ...c, [id]: false }));
            }}
            toggleConfirmed={(id) => setConfirmedLines((c) => ({ ...c, [id]: !c[id] }))}
            reasons={rateReasons}
            setReason={(id, v) => setRateReasons((r) => ({ ...r, [id]: v }))}
          />
          <ClassRateGroup
            title="Wellzone"
            items={guideSplit.wellzone}
            rates={rates}
            myRates={myRates}
            confirmed={confirmedLines}
            setRate={(id, v) => {
              setRates((r) => ({ ...r, [id]: v }));
              setConfirmedLines((c) => ({ ...c, [id]: false }));
            }}
            toggleConfirmed={(id) => setConfirmedLines((c) => ({ ...c, [id]: !c[id] }))}
            reasons={rateReasons}
            setReason={(id, v) => setRateReasons((r) => ({ ...r, [id]: v }))}
          />
          <EventsPrivateSection lines={eventLines} setLines={setEventLines} />
          <div className="rounded-2xl border border-[#c5d4b8]/80 bg-[#f4f7f0]/70 p-5 text-right shadow-sm">
            <p className="text-xs font-semibold uppercase tracking-wide text-[#3d4f36]">
              Running total
            </p>
            <p className="mt-1 font-display text-3xl font-bold">{formatRand(guideTotal)}</p>
          </div>
        </div>
      )}

      <h3 className="mt-8 mb-3 font-display text-lg font-semibold">My invoices</h3>
      <InvoicesList
        loading={loadingInvoices}
        rows={invoices.filter((i) => i.guide_id === me)}
        isAdmin={false}
        onOpen={(inv) => setDetail(inv)}
      />

      <Dialog open={isGuide && !!detail} onOpenChange={(o) => !o && setDetail(null)}>
        <InvoiceDetail
          inv={detail}
          isAdmin={false}
          onApprove={() => detail && void setStatus(detail, "approved")}
          onMarkPaid={() => detail && void setStatus(detail, "paid")}
          onEmailCopy={detail && detail.guide_id === me ? () => void sendCopy(detail) : undefined}
          sendingCopy={sendingCopy}
        />
      </Dialog>

      <AlertDialog open={confirmSubmitOpen} onOpenChange={setConfirmSubmitOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Submit this invoice?</AlertDialogTitle>
            <AlertDialogDescription>
              Total: {formatRand(guideTotal)}. Once submitted, the directors will review and
              approve.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={submitting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                void submitGuideInvoice();
              }}
              disabled={submitting}
              className="bg-[#a3b693] text-white hover:bg-[#8fa67d]"
            >
              {submitting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              Submit
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );

  if (isGuide) return guideView;

  // Director / management view
  return (
    <div>
      <PageHeader
        title="Payouts"
        description={loadingInvoices ? "Loading…" : `${invoices.length} invoices`}
      />

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="mb-4 h-auto max-w-full flex-wrap justify-start">
          <TabsTrigger value="submitted">
            Submitted ({invoices.filter((i) => i.status === "pending").length})
          </TabsTrigger>
          <TabsTrigger value="inbox">All invoices</TabsTrigger>
          {isAdmin ? <TabsTrigger value="rates">Guide rates</TabsTrigger> : null}
          {teaches ? <TabsTrigger value="mine">My invoice</TabsTrigger> : null}
        </TabsList>
        {isAdmin ? (
          <TabsContent value="rates" className="mt-0">
            <BillToSection />
            <GuideRatesSection />
          </TabsContent>
        ) : null}
        {teaches ? (
          <TabsContent value="mine" className="mt-0">
            {guideView}
          </TabsContent>
        ) : null}
        <TabsContent value="submitted" className="mt-0">
          {isAdmin ? <IncompleteGuideDetails /> : null}
          <p className="mb-3 text-sm text-muted-foreground">
            Invoices guides have submitted that are waiting for approval. Pay cycle: 26th to 25th,
            due by the 27th.
            <span className="font-medium text-destructive"> Late</span> means submitted after the
            27th.
          </p>
          <InvoicesList
            loading={loadingInvoices}
            rows={invoices.filter((i) => i.status === "pending")}
            isAdmin={isAdmin}
            showLate
            onOpen={(inv) => setDetail(inv)}
            onApprove={(inv) => void setStatus(inv, "approved")}
            onMarkPaid={(inv) => void setStatus(inv, "paid")}
          />
        </TabsContent>
        <TabsContent value="inbox" className="mt-0">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-md border border-border bg-muted/40 px-2 py-1 text-xs font-semibold text-muted-foreground">
              <Filter className="h-3.5 w-3.5" aria-hidden />
              Filters
              {adminInvoiceFilterCount > 0 ? (
                <span className="rounded-full bg-primary px-1.5 py-0.5 text-[10px] font-bold text-primary-foreground">
                  {adminInvoiceFilterCount}
                </span>
              ) : null}
            </span>
            {adminInvoiceFilterCount > 0 ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 gap-1 text-xs text-muted-foreground"
                onClick={clearAdminInvoiceFilters}
              >
                <X className="h-3.5 w-3.5" aria-hidden />
                Clear filters
              </Button>
            ) : null}
          </div>
          <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
            <div className="relative w-full sm:max-w-xs">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search by guide…"
                className="w-full rounded-lg border border-border bg-card py-2.5 pl-9 pr-3 text-sm outline-none focus:border-primary"
              />
            </div>
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="w-full sm:w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All statuses</SelectItem>
                <SelectItem value="pending">Pending</SelectItem>
                <SelectItem value="approved">Approved</SelectItem>
                <SelectItem value="paid">Paid</SelectItem>
              </SelectContent>
            </Select>
            <Select value={guideFilter} onValueChange={setGuideFilter}>
              <SelectTrigger className="w-full sm:w-52">
                <SelectValue placeholder="Guide" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All guides</SelectItem>
                {guideOptions.map((g) => (
                  <SelectItem key={g.id} value={g.id}>
                    {g.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="w-full sm:w-40"
              aria-label="From date"
            />
            <Input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="w-full sm:w-40"
              aria-label="To date"
            />
            <Select
              value={sort}
              onValueChange={(v) =>
                setSort(v as "submitted_desc" | "guide_name_asc" | "amount_desc" | "status")
              }
            >
              <SelectTrigger className="w-full sm:w-56">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="submitted_desc">Submitted date (newest)</SelectItem>
                <SelectItem value="guide_name_asc">Guide name A–Z</SelectItem>
                <SelectItem value="amount_desc">Amount high–low</SelectItem>
                <SelectItem value="status">Status</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <InvoicesList
            loading={loadingInvoices}
            rows={pageRows}
            isAdmin={isAdmin}
            onOpen={(inv) => setDetail(inv)}
            onApprove={(inv) => void setStatus(inv, "approved")}
            onMarkPaid={(inv) => void setStatus(inv, "paid")}
          />

          {!loadingInvoices && filteredInvoices.length > 0 && (
            <div className="mt-4 flex items-center justify-between gap-3 text-xs text-muted-foreground">
              <span>
                Page {page} of {pageCount} · {filteredInvoices.length} total
              </span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={page <= 1}
                >
                  <ChevronLeft className="h-4 w-4" /> Prev
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setPage((p) => Math.min(pageCount, p + 1))}
                  disabled={page >= pageCount}
                >
                  Next <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            </div>
          )}
        </TabsContent>
      </Tabs>

      <Dialog open={!!detail} onOpenChange={(o) => !o && setDetail(null)}>
        <InvoiceDetail
          inv={detail}
          isAdmin={isAdmin}
          onUpdated={(next) => {
            setDetail(next);
            void loadInvoices();
          }}
          onApprove={() => detail && void setStatus(detail, "approved")}
          onMarkPaid={() => detail && void setStatus(detail, "paid")}
          onEmailCopy={detail && detail.guide_id === me ? () => void sendCopy(detail) : undefined}
          sendingCopy={sendingCopy}
        />
      </Dialog>
    </div>
  );
}

function InvoicesList({
  loading,
  rows,
  isAdmin,
  onOpen,
  onApprove,
  onMarkPaid,
  showLate = false,
}: {
  loading: boolean;
  rows: InvoiceRow[];
  isAdmin: boolean;
  showLate?: boolean;
  onOpen: (inv: InvoiceRow) => void;
  onApprove?: (inv: InvoiceRow) => void;
  onMarkPaid?: (inv: InvoiceRow) => void;
}) {
  if (loading) {
    return (
      <div className="space-y-3 rounded-2xl border border-border bg-card p-5">
        {Array.from({ length: 5 }).map((_, i) => (
          <Skeleton key={i} className="h-12 w-full" />
        ))}
      </div>
    );
  }
  if (rows.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-border bg-card py-16 text-center">
        <CircleDollarSign className="h-10 w-10 text-muted-foreground" strokeWidth={1.5} />
        <p className="text-sm text-muted-foreground">No invoices yet.</p>
      </div>
    );
  }
  const actions = (i: InvoiceRow) =>
    isAdmin ? (
      <div className="flex justify-end gap-2" onClick={(e) => e.stopPropagation()}>
        {i.status === "pending" && onApprove && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="gap-1"
            onClick={() => onApprove(i)}
          >
            <Check className="h-3.5 w-3.5" /> Approve
          </Button>
        )}
        {i.status === "approved" && onMarkPaid && (
          <Button
            type="button"
            size="sm"
            className="gap-1 bg-[#a3b693] text-white hover:bg-[#8fa67d]"
            onClick={() => onMarkPaid(i)}
          >
            <Check className="h-3.5 w-3.5" /> Mark paid
          </Button>
        )}
      </div>
    ) : null;
  const statusBadge = (i: InvoiceRow) => (
    <span
      className={cn(
        "inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide",
        STATUS_BADGE[i.status],
      )}
    >
      {i.status}
    </span>
  );
  return (
    <>
      {/* Phones: one card per invoice, nothing cut off at the sides. */}
      <div className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-card md:hidden">
        {rows.map((i) => (
          <div
            key={i.id}
            role="link"
            tabIndex={0}
            onClick={() => onOpen(i)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onOpen(i);
              }
            }}
            className="cursor-pointer px-4 py-3 active:bg-muted/30"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="font-semibold leading-snug">
                  {i.guideName}
                  {showLate && isLateInvoice(i) ? (
                    <span className="ml-2 rounded-full bg-destructive/10 px-2 py-0.5 text-[10px] font-semibold uppercase text-destructive">
                      Late
                    </span>
                  ) : null}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {i.period_start ? formatDay(i.period_start) : "—"} –{" "}
                  {i.period_end ? formatDay(i.period_end) : "—"}
                </p>
                <p className="text-xs text-muted-foreground">
                  Submitted {formatDate(i.submitted_at)}
                </p>
              </div>
              <div className="shrink-0 text-right">
                <p className="font-semibold tabular-nums">{formatRand(i.total_amount)}</p>
                <div className="mt-1">{statusBadge(i)}</div>
              </div>
            </div>
            {isAdmin && (i.status === "pending" || i.status === "approved") ? (
              <div className="mt-2">{actions(i)}</div>
            ) : null}
          </div>
        ))}
      </div>

      <div className="hidden min-w-0 overflow-x-auto rounded-2xl border border-border bg-card md:block">
        <table className="w-full min-w-[720px] text-sm">
          <thead className="bg-muted/40">
            <tr className="text-left text-xs uppercase tracking-wider text-muted-foreground">
              <th className="px-5 py-3 font-medium">Guide</th>
              <th className="px-5 py-3 font-medium">Submitted</th>
              <th className="px-5 py-3 font-medium">Period</th>
              <th className="px-5 py-3 font-medium">Total</th>
              <th className="px-5 py-3 font-medium">Status</th>
              {isAdmin && <th className="px-5 py-3 text-right font-medium">Actions</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((i) => (
              <tr
                key={i.id}
                role="link"
                tabIndex={0}
                onClick={() => onOpen(i)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onOpen(i);
                  }
                }}
                className="cursor-pointer border-t border-border hover:bg-muted/30"
              >
                <td className="px-5 py-3 font-semibold">
                  {i.guideName}
                  {showLate && isLateInvoice(i) ? (
                    <span className="ml-2 rounded-full bg-destructive/10 px-2 py-0.5 text-[10px] font-semibold uppercase text-destructive">
                      Late
                    </span>
                  ) : null}
                </td>
                <td className="whitespace-nowrap px-5 py-3 text-muted-foreground">
                  {formatDate(i.submitted_at)}
                </td>
                <td className="whitespace-nowrap px-5 py-3 text-muted-foreground">
                  {i.period_start ? formatDay(i.period_start) : "—"} —{" "}
                  {i.period_end ? formatDay(i.period_end) : "—"}
                </td>
                <td className="whitespace-nowrap px-5 py-3 tabular-nums">
                  {formatRand(i.total_amount)}
                </td>
                <td className="px-5 py-3">{statusBadge(i)}</td>
                {isAdmin && (
                  <td className="px-5 py-3 text-right" onClick={(e) => e.stopPropagation()}>
                    <div className="flex justify-end gap-2">
                      {i.status === "pending" && onApprove && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="gap-1"
                          onClick={() => onApprove(i)}
                        >
                          <Check className="h-3.5 w-3.5" /> Approve
                        </Button>
                      )}
                      {i.status === "approved" && onMarkPaid && (
                        <Button
                          type="button"
                          size="sm"
                          className="gap-1 bg-[#a3b693] text-white hover:bg-[#8fa67d]"
                          onClick={() => onMarkPaid(i)}
                        >
                          <Check className="h-3.5 w-3.5" /> Mark paid
                        </Button>
                      )}
                    </div>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function ClassRateGroup({
  title,
  items,
  rates,
  myRates,
  confirmed,
  setRate,
  toggleConfirmed,
  reasons,
  setReason,
}: {
  title: string;
  items: LineItem[];
  rates: Record<string, string>;
  myRates: GuideRateRule[];
  confirmed: Record<string, boolean>;
  setRate: (id: string, v: string) => void;
  toggleConfirmed: (id: string) => void;
  reasons: Record<string, string>;
  setReason: (id: string, v: string) => void;
}) {
  const [rosterFor, setRosterFor] = useState<LineItem | null>(null);
  if (items.length === 0) return null;
  return (
    <section className="rounded-2xl border border-border bg-card p-4">
      <ClassRosterSheet
        open={rosterFor !== null}
        onOpenChange={(o) => !o && setRosterFor(null)}
        session={
          rosterFor
            ? {
                id: rosterFor.class_id ?? "",
                name: rosterFor.class_name,
                starts_at: rosterFor.starts_at,
                capacity: rosterFor.capacity,
                booked_count: rosterFor.participants,
              }
            : null
        }
      />
      <h4 className="mb-3 font-display text-base font-semibold">{title}</h4>
      <ul className="divide-y divide-border">
        {items.map((it) => (
          <li
            key={it.class_id}
            className={cn(
              "grid grid-cols-1 items-center gap-3 py-3 sm:grid-cols-[1fr_auto]",
              it.empty_outcome === "left" && "opacity-45",
            )}
          >
            <div className="min-w-0">
              <p className="flex flex-wrap items-center gap-2 font-semibold">
                <button
                  type="button"
                  onClick={() => setRosterFor(it)}
                  className="truncate text-left underline decoration-dotted underline-offset-2"
                >
                  {it.class_name}
                </button>
                {it.complimentary ? (
                  <span className="rounded-full bg-[#d4af37]/20 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#8a6d12]">
                    Complimentary
                  </span>
                ) : null}
                {it.empty_outcome ? (
                  <span
                    className={cn(
                      "rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide",
                      it.empty_outcome === "left"
                        ? "bg-destructive/10 text-destructive"
                        : "bg-[#5f7a52]/15 text-[#3d4f36]",
                    )}
                  >
                    {it.empty_outcome === "left" ? "Left" : "Stayed"}
                  </span>
                ) : null}
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {formatDay(it.starts_at)} ·{" "}
                {new Date(it.starts_at).toLocaleTimeString("en-ZA", {
                  hour: "numeric",
                  minute: "2-digit",
                  timeZone: TZ,
                })}{" "}
                · {it.location ?? "—"} ·{" "}
                <button
                  type="button"
                  onClick={() => setRosterFor(it)}
                  className="font-medium text-[#3d4f36] underline decoration-dotted underline-offset-2"
                >
                  {it.participants}/{it.capacity} participants
                </button>
              </p>
            </div>
            {it.empty_outcome === "left" ? (
              <p className="text-xs text-muted-foreground sm:text-right">
                Nobody came and you left, so this class isn&apos;t paid.
              </p>
            ) : (
              <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                {(() => {
                  const id = it.class_id ?? "";
                  const rule = ruleRateFor(myRates, it.class_type, it.participants);
                  const v = rates[id] ?? "";
                  if (v === "free") return null;
                  if (rule == null)
                    return <span className="text-[11px] text-muted-foreground">No rate set</span>;
                  if (Number(v || 0) !== rule)
                    return (
                      <span className="text-[11px] font-semibold text-[#8a6d12]">
                        Your rate is R{rule.toLocaleString("en-ZA")}
                      </span>
                    );
                  return null;
                })()}
                <Label htmlFor={`rate-${it.class_id}`} className="text-xs text-muted-foreground">
                  Rate (ZAR)
                </Label>
                <Input
                  id={`rate-${it.class_id}`}
                  type="number"
                  min={0}
                  disabled={rates[it.class_id ?? ""] === "free"}
                  value={
                    rates[it.class_id ?? ""] === "free" ? "" : (rates[it.class_id ?? ""] ?? "")
                  }
                  placeholder={rates[it.class_id ?? ""] === "free" ? "Free" : ""}
                  onChange={(e) => setRate(it.class_id ?? "", e.target.value)}
                  className="w-28 text-right"
                />
                <button
                  type="button"
                  onClick={() =>
                    setRate(it.class_id ?? "", rates[it.class_id ?? ""] === "free" ? "" : "free")
                  }
                  className={
                    rates[it.class_id ?? ""] === "free"
                      ? "rounded-full border border-[#5f7a52] bg-[#5f7a52] px-3 py-1.5 text-xs font-semibold text-white"
                      : "rounded-full border border-border px-3 py-1.5 text-xs font-semibold text-muted-foreground"
                  }
                  title="I taught this class for free"
                >
                  Free
                </button>
                <button
                  type="button"
                  onClick={() => toggleConfirmed(it.class_id ?? "")}
                  aria-pressed={!!confirmed[it.class_id ?? ""]}
                  className={
                    confirmed[it.class_id ?? ""]
                      ? "inline-flex items-center gap-1 rounded-full border border-[#5f7a52] bg-[#5f7a52] px-3 py-1.5 text-xs font-semibold text-white"
                      : "inline-flex items-center gap-1 rounded-full border border-border px-3 py-1.5 text-xs font-semibold text-muted-foreground"
                  }
                >
                  <Check className="h-3.5 w-3.5" />
                  Confirmed
                </button>
              </div>
            )}
            {(() => {
              const id = it.class_id ?? "";
              if (it.empty_outcome === "left" || !rateDiffersFromRule(rates[id], myRates, it))
                return null;
              const rule = ruleRateFor(myRates, it.class_type, it.participants);
              return (
                <div className="sm:col-span-2">
                  <Label htmlFor={`reason-${id}`} className="text-xs font-semibold text-[#8a6d12]">
                    Your rate for this class is {formatRand(Number(rule))}. Why are you changing it?
                  </Label>
                  <Input
                    id={`reason-${id}`}
                    value={reasons[id] ?? ""}
                    onChange={(e) => setReason(id, e.target.value)}
                    placeholder="Reason (required)"
                    className="mt-1"
                  />
                </div>
              );
            })()}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Payouts: events and private sessions the guide adds by hand (not on the schedule). */
function EventsPrivateSection({
  lines,
  setLines,
}: {
  lines: EventLine[];
  setLines: Dispatch<SetStateAction<EventLine[]>>;
}) {
  const update = (id: string, patch: Partial<EventLine>) =>
    setLines((ls) => ls.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  return (
    <section className="rounded-2xl border border-border bg-card p-4">
      <h4 className="font-display text-base font-semibold">Events / Private</h4>
      <p className="mb-3 text-xs text-muted-foreground">
        Events, private sessions or anything else you taught that isn&apos;t on the schedule.
      </p>
      <ul className="space-y-3">
        {lines.map((l) => (
          <li key={l.id} className="grid gap-2 sm:grid-cols-[9rem_1fr_7rem_auto] sm:items-end">
            <div className="grid gap-1">
              <Label className="text-xs">Date</Label>
              <Input
                type="date"
                value={l.date}
                onChange={(e) => update(l.id, { date: e.target.value })}
              />
            </div>
            <div className="grid gap-1">
              <Label className="text-xs">What it was</Label>
              <Input
                value={l.description}
                onChange={(e) => update(l.id, { description: e.target.value })}
                placeholder="e.g. Private reformer session, corporate event"
              />
            </div>
            <div className="grid gap-1">
              <Label className="text-xs">Amount (R)</Label>
              <Input
                inputMode="decimal"
                value={l.amount}
                onChange={(e) => update(l.id, { amount: e.target.value })}
                placeholder="e.g. 600"
                className="text-right"
              />
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-destructive"
              onClick={() => setLines((ls) => ls.filter((x) => x.id !== l.id))}
            >
              Remove
            </Button>
          </li>
        ))}
      </ul>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="mt-3"
        onClick={() =>
          setLines((ls) => [
            ...ls,
            { id: crypto.randomUUID(), date: "", description: "", amount: "" },
          ])
        }
      >
        + Add event / private session
      </Button>
    </section>
  );
}

/** A typed rate that isn't the guide's set rate for this class (Free doesn't count). */
function rateDiffersFromRule(
  value: string | undefined,
  myRates: GuideRateRule[],
  it: LineItem,
): boolean {
  if (!value || value === "free") return false;
  const rule = ruleRateFor(myRates, it.class_type, it.participants);
  return rule != null && Number(value) !== Number(rule);
}

/** Classes marked "Teacher left" (empty class, guide went home): never paid. */
async function fetchLeftClassIds(lines: LineItem[]): Promise<Set<string>> {
  const ids = lines.map((l) => l.class_id).filter((x): x is string => Boolean(x));
  if (ids.length === 0) return new Set();
  const { data } = await supabase
    .from("empty_class_checkins")
    .select("class_id")
    .in("class_id", ids)
    .eq("outcome", "left");
  return new Set(((data ?? []) as { class_id: string }[]).map((r) => r.class_id));
}

function InvoiceDetail({
  inv,
  isAdmin,
  onUpdated,
  onApprove,
  onMarkPaid,
  onEmailCopy,
  sendingCopy,
}: {
  inv: InvoiceRow | null;
  isAdmin: boolean;
  onApprove: () => void;
  onMarkPaid: () => void;
  onEmailCopy?: () => void;
  sendingCopy?: boolean;
  /** Admin changed a line's rate on a pending invoice. */
  onUpdated?: (inv: InvoiceRow) => void;
}) {
  // Admin: change one class's rate on a pending invoice (e.g. a guide typed R760 instead of R380).
  const [editIdx, setEditIdx] = useState<number | null>(null);
  const [editValue, setEditValue] = useState("");
  const [savingRate, setSavingRate] = useState(false);
  const canEditRates = isAdmin && inv?.status === "pending";
  const saveRate = async (idx: number, value: number) => {
    if (!inv) return;
    if (!Number.isFinite(value) || value < 0) {
      toast.error("Enter a rate of R0 or more");
      return;
    }
    const lines = inv.line_items.map((l, i) =>
      i === idx ? { ...l, rate_zar: value, free: value === 0 ? l.free : false } : l,
    );
    await saveLines(
      lines,
      (total) => `Rate changed to ${formatRand(value)}. New total ${formatRand(total)}.`,
    );
  };
  // Take a class off (e.g. a cover: another guide taught it).
  const removeLine = async (idx: number) => {
    if (!inv) return;
    const lines = inv.line_items.filter((_, i) => i !== idx);
    await saveLines(lines, (total) => `Class taken off. New total ${formatRand(total)}.`);
  };
  const saveLines = async (lines: LineItem[], message: (total: number) => string) => {
    if (!inv) return;
    const total = lines.reduce((sum, l) => sum + (l.free ? 0 : Number(l.rate_zar || 0)), 0);
    setSavingRate(true);
    const { error } = await supabase
      .from("guide_invoices")
      .update({ line_items: lines, total_amount: total })
      .eq("id", inv.id);
    setSavingRate(false);
    if (error) {
      toast.error(supabaseErrorMessage(error, "Could not change the rate"));
      return;
    }
    setEditIdx(null);
    toast.success(message(total));
    onUpdated?.({ ...inv, line_items: lines, total_amount: total });
  };
  // Invoices submitted before invoicing details existed (or before a guide filled them in)
  // have no copy saved. Show the guide's current details and Longkloof's Billed to instead.
  const [fallbackDetails, setFallbackDetails] = useState<GuideInvoiceDetails | null>(null);
  const [fallbackBillTo, setFallbackBillTo] = useState<BillTo | null>(null);
  const [leftIds, setLeftIds] = useState<Set<string>>(new Set());
  useEffect(() => {
    setLeftIds(new Set());
    if (!inv || inv.status !== "pending") return;
    let alive = true;
    void fetchLeftClassIds(inv.line_items ?? []).then((ids) => alive && setLeftIds(ids));
    return () => {
      alive = false;
    };
  }, [inv]);
  const payableTotal =
    leftIds.size > 0
      ? (inv?.line_items ?? [])
          .filter((l) => !l.class_id || !leftIds.has(l.class_id))
          .reduce((sum, l) => sum + (l.free ? 0 : Number(l.rate_zar || 0)), 0)
      : (inv?.total_amount ?? 0);
  useEffect(() => {
    setFallbackDetails(null);
    setFallbackBillTo(null);
    if (!inv) return;
    if (!inv.guide_details && inv.guide_id) {
      void loadGuideDetails(inv.guide_id).then((d) =>
        setFallbackDetails(missingDetails(d).length < 5 ? d : null),
      );
    }
    if (!inv.bill_to) void loadBillTo().then(setFallbackBillTo);
  }, [inv]);
  const shownDetails = inv?.guide_details ?? fallbackDetails;
  const shownBillTo = inv?.bill_to ?? fallbackBillTo;
  const usingFallback = Boolean(inv && !inv.guide_details && fallbackDetails);

  return (
    <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
      <DialogHeader>
        <DialogTitle>{inv ? `Invoice — ${inv.guideName}` : "Invoice"}</DialogTitle>
      </DialogHeader>
      {inv && (
        <div className="space-y-4 text-sm">
          <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
            <span>Submitted: {formatDate(inv.submitted_at)}</span>
            <span>
              Period: {inv.period_start ? formatDay(inv.period_start) : "—"} —{" "}
              {inv.period_end ? formatDay(inv.period_end) : "—"}
            </span>
            <span>Status: {inv.status}</span>
            {inv.invoice_number ? <span>{inv.invoice_number}</span> : null}
          </div>
          {onEmailCopy ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onEmailCopy}
              disabled={sendingCopy}
              className="gap-2"
            >
              {sendingCopy ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Send className="h-4 w-4" />
              )}
              Email me a copy
            </Button>
          ) : null}
          {/* The invoice's From (guide's invoicing details) and Billed to (studio), as submitted. */}
          {shownDetails || shownBillTo || (inv && !shownDetails) ? (
            <div className="grid gap-3 rounded-xl border border-border bg-muted/20 p-3 text-xs leading-relaxed sm:grid-cols-2">
              <div>
                <p className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                  From
                </p>
                {shownDetails ? (
                  <>
                    <p className="font-semibold">{shownDetails.invoice_name}</p>
                    {shownDetails.address ? (
                      <p className="whitespace-pre-line">{shownDetails.address}</p>
                    ) : null}
                    {shownDetails.id_or_reg_number ? (
                      <p>ID / Reg: {shownDetails.id_or_reg_number}</p>
                    ) : null}
                    {shownDetails.vat_number ? <p>VAT: {shownDetails.vat_number}</p> : null}
                    {shownDetails.phone ? <p>{shownDetails.phone}</p> : null}
                    {shownDetails.email ? <p>{shownDetails.email}</p> : null}
                  </>
                ) : (
                  <p className="text-muted-foreground">
                    {
                      "This guide hasn't added their invoicing details yet. Ask them to fill them in under Payouts."
                    }
                  </p>
                )}
              </div>
              <div>
                <p className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Billed to
                </p>
                {shownBillTo ? (
                  <>
                    <p className="font-semibold">{shownBillTo.name}</p>
                    {shownBillTo.address ? (
                      <p className="whitespace-pre-line">{shownBillTo.address}</p>
                    ) : null}
                    {shownBillTo.reg ? <p>Reg: {shownBillTo.reg}</p> : null}
                    {shownBillTo.vat ? <p>VAT: {shownBillTo.vat}</p> : null}
                    {shownBillTo.email ? <p>{shownBillTo.email}</p> : null}
                  </>
                ) : (
                  <p className="text-muted-foreground">Not recorded</p>
                )}
              </div>
              {usingFallback ? (
                <p className="text-[11px] text-muted-foreground sm:col-span-2">
                  Not saved with this invoice (submitted before invoicing details existed). Showing
                  the guide&apos;s current details.
                </p>
              ) : null}
              {shownDetails ? (
                <div className="sm:col-span-2">
                  <p className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Banking details
                  </p>
                  <p>
                    {shownDetails.bank_name} · {shownDetails.account_holder} ·{" "}
                    {shownDetails.account_number} · Branch {shownDetails.branch_code}
                    {shownDetails.account_type ? ` · ${shownDetails.account_type}` : ""}
                  </p>
                </div>
              ) : null}
            </div>
          ) : null}
          <div className="overflow-x-auto rounded-xl border border-border">
            <table className="w-full text-sm">
              <thead className="bg-muted/40 text-xs uppercase tracking-wider text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 text-left">Date</th>
                  <th className="px-3 py-2 text-left">Class</th>
                  <th className="px-3 py-2 text-left">Type</th>
                  <th className="px-3 py-2 text-right">Participants</th>
                  <th className="px-3 py-2 text-right">Base rate</th>
                  <th className="px-3 py-2 text-right">Rate</th>
                </tr>
              </thead>
              <tbody>
                {inv.line_items.map((li, idx) => {
                  const left = Boolean(li.class_id && leftIds.has(li.class_id));
                  return (
                    <tr
                      key={idx}
                      className={cn(
                        "border-t border-border",
                        left && "text-muted-foreground line-through",
                      )}
                    >
                      <td className="px-3 py-2">{formatDay(li.starts_at)}</td>
                      <td className="px-3 py-2">
                        {li.class_name}
                        {left ? (
                          <span className="ml-2 inline-block rounded-full bg-destructive/10 px-2 py-0.5 text-[10px] font-semibold uppercase text-destructive no-underline">
                            Teacher left · not paid
                          </span>
                        ) : null}
                      </td>
                      <td className="px-3 py-2 text-muted-foreground">
                        {li.manual ? "Event / private" : li.class_type}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">
                        {li.manual ? "—" : `${li.participants}/${li.capacity}`}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">
                        {li.rule_rate_zar != null ? formatRand(li.rule_rate_zar) : "—"}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">
                        {li.rule_rate_zar != null ? formatRand(li.rule_rate_zar) : "—"}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">
                        {editIdx === idx ? (
                          <span className="inline-flex items-center gap-1">
                            <Input
                              type="number"
                              inputMode="numeric"
                              min={0}
                              value={editValue}
                              onChange={(e) => setEditValue(e.target.value)}
                              className="h-8 w-20 text-right"
                              autoFocus
                            />
                            <Button
                              type="button"
                              size="sm"
                              className="h-8 px-2"
                              disabled={savingRate}
                              onClick={() => void saveRate(idx, Number(editValue))}
                            >
                              Save
                            </Button>
                          </span>
                        ) : canEditRates && !left ? (
                          <button
                            type="button"
                            onClick={() => {
                              setEditIdx(idx);
                              setEditValue(String(li.free ? 0 : li.rate_zar));
                            }}
                            className="underline decoration-dotted underline-offset-2"
                            title="Change this rate"
                          >
                            {li.free ? "Free" : formatRand(li.rate_zar)}
                          </button>
                        ) : li.free ? (
                          "Free"
                        ) : (
                          formatRand(li.rate_zar)
                        )}
                        {!li.free &&
                        li.rule_rate_zar != null &&
                        li.rule_rate_zar !== li.rate_zar ? (
                          <span className="block text-[11px] font-semibold text-[#8a6d12]">
                            Rate is {formatRand(li.rule_rate_zar)}
                            {li.rate_reason ? (
                              <span className="block font-normal text-foreground">
                                Reason: “{li.rate_reason}”
                              </span>
                            ) : null}
                            {canEditRates && !left && editIdx !== idx ? (
                              <button
                                type="button"
                                disabled={savingRate}
                                onClick={() => void saveRate(idx, Number(li.rule_rate_zar))}
                                className="ml-1 rounded bg-[#a3b693] px-1.5 py-0.5 text-[10px] font-semibold text-white"
                              >
                                Use {formatRand(li.rule_rate_zar)}
                              </button>
                            ) : null}
                          </span>
                        ) : null}
                        {canEditRates && editIdx !== idx ? (
                          <button
                            type="button"
                            disabled={savingRate}
                            onClick={() => void removeLine(idx)}
                            className="mt-0.5 block w-full text-right text-[11px] font-semibold text-destructive no-underline"
                          >
                            Remove
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="border-t border-border bg-muted/20">
                  <td colSpan={5} className="px-3 py-2 text-right font-semibold">
                    Total
                  </td>
                  <td className="px-3 py-2 text-right font-bold tabular-nums">
                    {leftIds.size > 0 ? (
                      <>
                        <span className="block text-[11px] font-normal text-muted-foreground line-through">
                          {formatRand(inv.total_amount)}
                        </span>
                        {formatRand(payableTotal)}
                      </>
                    ) : (
                      formatRand(inv.total_amount)
                    )}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
          <div className="rounded-lg border border-border px-3 py-2">
            <p className="text-sm font-semibold">
              {inv.rates_confirmed ? "✓ Guide confirmed their rates" : "Rates not confirmed"}
            </p>
            {inv.rates_comment ? (
              <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">
                “{inv.rates_comment}”
              </p>
            ) : null}
          </div>
          {inv.notes && (
            <div>
              <Label>Notes</Label>
              <Textarea readOnly value={inv.notes} className="mt-1" />
            </div>
          )}
        </div>
      )}
      <DialogFooter>
        {isAdmin && inv?.status === "pending" && (
          <Button type="button" variant="outline" className="gap-2" onClick={onApprove}>
            <Check className="h-4 w-4" /> Approve
          </Button>
        )}
        {isAdmin && inv?.status === "approved" && (
          <Button
            type="button"
            className="gap-2 bg-[#a3b693] text-white hover:bg-[#8fa67d]"
            onClick={onMarkPaid}
          >
            <Check className="h-4 w-4" /> Mark paid
          </Button>
        )}
      </DialogFooter>
    </DialogContent>
  );
}
