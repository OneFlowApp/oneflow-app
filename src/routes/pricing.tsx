import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ChevronDown, Gift, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/AppShell";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { getUser, supabase } from "@/lib/supabase";
import { edgeFunctionErrorMessage, supabaseErrorMessage } from "@/lib/supabaseErrors";
import {
  maxPackFlowPointsRedemption,
  parseFlowPointsConversionRate,
} from "@/lib/flowPointsRedemption";
import { useStudioWhatsAppUrl } from "@/lib/studioContact";
import { cn } from "@/lib/utils";
import { promoAppliesToProduct, type PromoScope } from "@/lib/promoApplies";

/** Legacy `?category=` deep links (e.g. from credit balances) open sections containing that category. */
const LINKABLE_PRICING_CATEGORIES = ["yoga", "wellzone", "all_access", "power"] as const;

type LinkablePricingCategory = (typeof LINKABLE_PRICING_CATEGORIES)[number];

/** Key for the trailing section holding packs without a pricing section. */
const MORE_OPTIONS_SECTION_ID = "__more_options";

export const Route = createFileRoute("/pricing")({
  head: () => ({
    meta: [
      { title: "Buy A Pass — One Flow" },
      { name: "description", content: "Class packs and passes for One Flow." },
    ],
  }),
  validateSearch: (raw: Record<string, unknown>) => {
    const category = typeof raw.category === "string" ? raw.category.trim().toLowerCase() : "";
    const allowed = new Set<string>(LINKABLE_PRICING_CATEGORIES);
    const renew = typeof raw.renew === "string" && /^[0-9a-f-]{36}$/i.test(raw.renew) ? raw.renew : undefined;
    const classId =
      typeof raw.class_id === "string" && /^[0-9a-f-]{36}$/i.test(raw.class_id) ? raw.class_id : undefined;
    return {
      category: allowed.has(category) ? (category as LinkablePricingCategory) : undefined,
      renew,
      class_id: classId,
    };
  },
  component: PricingPage,
});

type PricingSectionRow = {
  id: string;
  name: string;
  caption: string | null;
  sort_order: number | null;
  is_active: boolean | null;
};

type PromoDetails = PromoScope & {
  discount_type: string;
  discount_value: number;
};

type ProductRow = {
  id: string;
  name: string;
  price_zar: number;
  credit_count: number | null;
  description: string | null;
  is_active?: boolean | null;
  is_staff_only?: boolean | null;
  sort_order?: number | null;
  category: string | null;
  allowed_class_types: string[] | null;
  validity_days?: number | null;
  pricing_section_id: string | null;
  access_scope: string | null;
  upgrade_price_zar: number | null;
  member_price_zar: number | null;
  is_continuous?: boolean | null;
  mat_included: boolean | null;
  shower_towel_included: boolean | null;
};

/** A monthly add-on offered at checkout (Admin → Products → "Offer as a monthly add-on"). */
type AddonOffer = {
  id: string;
  name: string;
  description: string | null;
  price_zar: number;
  mat_included: boolean | null;
  shower_towel_included: boolean | null;
  offer_with_product_ids: string[];
};

function formatPriceZar(zar: number) {
  const n = Number(zar);
  if (Number.isNaN(n)) return "R—";
  return `R${n.toLocaleString("en-ZA", { maximumFractionDigits: 0, minimumFractionDigits: 0 })}`;
}

/** Credits line for display; omit row when null (unknown count). */
function creditsLine(p: ProductRow): string | null {
  const raw = p.credit_count;
  const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
  if (!Number.isFinite(n)) return null;
  if (n >= 999) return "Unlimited";
  if (n === 1) return "1 class";
  return `${Math.trunc(n)} classes`;
}

function dedupeProductsById(rows: ProductRow[]): ProductRow[] {
  const byId = new Map<string, ProductRow>();
  for (const row of rows) {
    if (row?.id && !byId.has(row.id)) byId.set(row.id, row);
  }
  return [...byId.values()];
}

/** Positive number or null. */
function positiveZar(raw: number | string | null | undefined): number | null {
  const n = Number(raw);
  return raw != null && Number.isFinite(n) && n > 0 ? n : null;
}

/** Promo discount (ZAR) for a pack price; mirrors the checkout function's rules for display only. */
function promoDiscountZar(
  promo: PromoDetails | null,
  product: ProductRow,
  priceZar: number,
): number {
  if (!promo) return 0;
  if (!promoAppliesToProduct(promo, product)) return 0;
  const value = Number(promo.discount_value) || 0;
  const discount = promo.discount_type === "percentage" ? (priceZar * value) / 100 : value;
  return Math.min(priceZar, Math.max(0, discount));
}

const EXCLUDED_PRICING_CATEGORIES = new Set(["staff", "cafe", "complimentary"]);

/** Belt-and-suspenders client filter matching the products query. */
function filterCustomerPricingProducts(rows: ProductRow[]): ProductRow[] {
  return rows.filter((p) => {
    if (p.is_staff_only === true) return false;
    if (Number(p.price_zar ?? 0) <= 0) return false;
    const cat = String(p.category ?? "").toLowerCase();
    return !EXCLUDED_PRICING_CATEGORIES.has(cat);
  });
}

function PricingPage() {
  const whatsappUrl = useStudioWhatsAppUrl();
  const router = useRouter();
  const search = Route.useSearch();
  const [products, setProducts] = useState<ProductRow[]>([]);
  const [pricingSections, setPricingSections] = useState<PricingSectionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [buyingId, setBuyingId] = useState<string | null>(null);
  /** Buying a pass as a gift for a friend. */
  const [giftFor, setGiftFor] = useState<{ id: string; name: string; price: number } | null>(null);
  const [giftRecipient, setGiftRecipient] = useState("");
  const [giftMessage, setGiftMessage] = useState("");
  const [giftBusy, setGiftBusy] = useState(false);

  const buyGift = async () => {
    if (!giftFor || giftBusy) return;
    const user = await getUser();
    if (!user) {
      toast.error("Please sign in to buy a gift");
      window.location.assign("/auth");
      return;
    }
    setGiftBusy(true);
    const origin = window.location.origin;
    const { data, error } = await supabase.functions.invoke("yoco-checkout", {
      body: {
        pack_id: giftFor.id,
        profile_id: user.id,
        gift: true,
        gift_recipient: giftRecipient.trim(),
        gift_message: giftMessage.trim(),
        success_url: `${origin}/gifts?bought=1`,
        cancel_url: `${origin}/pricing`,
      },
    });
    setGiftBusy(false);
    const redirect =
      (data as { redirectUrl?: string; redirect_url?: string } | null)?.redirectUrl ??
      (data as { redirect_url?: string } | null)?.redirect_url;
    if (error || !redirect) {
      toast.error(supabaseErrorMessage(error, "Could not start the payment"));
      return;
    }
    window.location.href = redirect;
  };
  /** Continuous Flow: when it's greyed out for this member (12 months after a gap). */
  const [cfBlockedUntil, setCfBlockedUntil] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const u = await getUser();
      if (!u) return;
      const { data } = await supabase.rpc("continuous_flow_status");
      const row = (Array.isArray(data) ? data[0] : data) as { eligible?: boolean; blocked_until?: string | null } | null;
      if (!cancelled) setCfBlockedUntil(row && row.eligible === false ? (row.blocked_until ?? "") : null);
    })();
    return () => {
      cancelled = true;
    };
  }, []);
  const [addonOffers, setAddonOffers] = useState<AddonOffer[]>([]);
  /** The pack waiting on the "add to your purchase?" question, with the add-ons offered. */
  const [upsell, setUpsell] = useState<{ packId: string; offers: AddonOffer[] } | null>(null);
  const [upsellPicked, setUpsellPicked] = useState<string[]>([]);
  const [checkoutSlow, setCheckoutSlow] = useState(false);
  const [promoInput, setPromoInput] = useState("");
  const [promoCode, setPromoCode] = useState("");
  const [promoDetails, setPromoDetails] = useState<PromoDetails | null>(null);
  const [promoStatus, setPromoStatus] = useState<
    { kind: "idle" } | { kind: "valid"; label: string } | { kind: "invalid"; message: string }
  >({ kind: "idle" });
  // Corporate codes: verify a work email before the code applies.
  const [promoVerify, setPromoVerify] = useState<{
    code: string;
    domains: string[];
    step: "email" | "otp";
    email: string;
    otp: string;
    busy: boolean;
    error: string;
    apply: () => void;
  } | null>(null);
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({});
  const [flowPointsState, setFlowPointsState] = useState<"loading" | "guest" | number>("loading");
  const [conversionRate, setConversionRate] = useState(10);
  const [useFlowPointsFor, setUseFlowPointsFor] = useState<Record<string, boolean>>({});
  const [openAccessUpgradeFor, setOpenAccessUpgradeFor] = useState<Record<string, boolean>>({});

  const sectionsToRender = useMemo(() => {
    const byPriceAsc = (a: ProductRow, b: ProductRow) => {
      const priceDiff = (Number(a.price_zar) || 0) - (Number(b.price_zar) || 0);
      if (priceDiff !== 0) return priceDiff;
      return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
    };

    const buckets = new Map<string, ProductRow[]>();
    for (const p of products) {
      const key = p.pricing_section_id ?? MORE_OPTIONS_SECTION_ID;
      const list = buckets.get(key) ?? [];
      list.push(p);
      buckets.set(key, list);
    }

    const sections: { id: string; title: string; caption: string | null; items: ProductRow[] }[] = [
      ...pricingSections.map((s) => ({
        id: s.id,
        title: s.name,
        caption: s.caption?.trim() ? s.caption.trim() : null,
        items: buckets.get(s.id) ?? [],
      })),
      {
        id: MORE_OPTIONS_SECTION_ID,
        title: "More options",
        caption: null,
        items: buckets.get(MORE_OPTIONS_SECTION_ID) ?? [],
      },
    ];

    return sections
      .filter((s) => s.items.length > 0)
      .map((s) => ({ ...s, items: [...s.items].sort(byPriceAsc) }));
  }, [products, pricingSections]);

  useEffect(() => {
    if (!search.category) return;
    const cat = search.category;
    const ids = sectionsToRender
      .filter((s) => s.items.some((p) => String(p.category ?? "").toLowerCase() === cat))
      .map((s) => s.id);
    if (ids.length === 0) return;
    setOpenSections((prev) => {
      const next = { ...prev };
      for (const id of ids) next[id] = true;
      return next;
    });
  }, [search.category, sectionsToRender]);

  useEffect(() => {
    let cancelled = false;

    async function fetchOnce() {
      setLoading(true);
      const [sectionsRes, paidRes] = await Promise.all([
        supabase
          .from("pricing_sections")
          .select("id, name, caption, sort_order, is_active")
          .eq("is_active", true)
          .order("sort_order", { ascending: true }),
        supabase
          .from("products")
          .select(
            "id, name, price_zar, credit_count, description, is_active, is_staff_only, sort_order, category, allowed_class_types, validity_days, pricing_section_id, access_scope, upgrade_price_zar, member_price_zar, mat_included, shower_towel_included, is_continuous",
          )
          .eq("is_active", true)
          .eq("is_addon", false)
          .eq("is_staff_only", false)
          .eq("is_class_ticket", false)
          .gt("price_zar", 0)
          .not("category", "in", "(staff,cafe,complimentary)")
          .order("category", { ascending: true })
          .order("price_zar", { ascending: true }),
      ]);

      if (cancelled) return;

      if (sectionsRes.error) {
        console.error(sectionsRes.error);
        setPricingSections([]);
      } else {
        setPricingSections(
          ((sectionsRes.data ?? []) as PricingSectionRow[]).filter((s) => s.is_active === true),
        );
      }

      if (paidRes.error) {
        console.error(paidRes.error);
        toast.error(supabaseErrorMessage(paidRes.error, "Could not load products"));
        setProducts([]);
        setLoading(false);
        return;
      }

      const rows = filterCustomerPricingProducts(
        dedupeProductsById((paidRes.data ?? []) as ProductRow[]),
      );
      setProducts(rows);
      setLoading(false);

      const { data: offerRows, error: offerErr } = await supabase
        .from("products")
        .select(
          "id, name, description, price_zar, mat_included, shower_towel_included, offer_with_product_ids",
        )
        .eq("is_active", true)
        .eq("is_staff_only", false)
        .gt("price_zar", 0);
      if (cancelled) return;
      if (offerErr) {
        console.warn("[pricing] add-on offers", offerErr.message);
        return;
      }
      setAddonOffers(
        ((offerRows ?? []) as Record<string, unknown>[])
          .map((r) => ({
            id: String(r.id),
            name: String(r.name ?? ""),
            description: r.description == null ? null : String(r.description),
            price_zar: Number(r.price_zar ?? 0),
            mat_included: r.mat_included as boolean | null,
            shower_towel_included: r.shower_towel_included as boolean | null,
            offer_with_product_ids: Array.isArray(r.offer_with_product_ids)
              ? (r.offer_with_product_ids as unknown[]).map(String)
              : [],
          }))
          .filter((a) => a.offer_with_product_ids.length > 0),
      );
    }

    void fetchOnce();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const user = await getUser();
      if (cancelled) return;
      if (!user) {
        setFlowPointsState("guest");
        return;
      }
      const [{ data: prof }, { data: rateRow }] = await Promise.all([
        supabase.from("profiles").select("flow_points").eq("id", user.id).maybeSingle(),
        supabase
          .from("studio_settings")
          .select("value")
          .eq("key", "flow_points_conversion_rate")
          .maybeSingle(),
      ]);
      if (cancelled) return;
      const fp = (prof as { flow_points?: number | null } | null)?.flow_points;
      setFlowPointsState(typeof fp === "number" && Number.isFinite(fp) ? Math.max(0, fp) : 0);
      setConversionRate(parseFlowPointsConversionRate(rateRow?.value as string | null | undefined));
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!buyingId) {
      setCheckoutSlow(false);
      return;
    }
    setCheckoutSlow(false);
    const t = window.setTimeout(() => setCheckoutSlow(true), 5000);
    return () => window.clearTimeout(t);
  }, [buyingId]);

  const toggleSection = (category: string) => {
    setOpenSections((prev) => ({ ...prev, [category]: !prev[category] }));
  };

  /** Add-ons set up in Admin → Products to be offered with this product. */
  const offersFor = (product: ProductRow): AddonOffer[] =>
    addonOffers.filter((a) => a.id !== product.id && a.offer_with_product_ids.includes(product.id));

  const buyNow = async (packId: string, addonIds?: string[]) => {
    if (buyingId) return;
    const user = await getUser();
    if (!user) {
      toast.error("Please sign in to purchase");
      window.location.assign("/auth");
      return;
    }

    const product = products.find((x) => x.id === packId);
    if (!product) {
      toast.error("Product not found");
      return;
    }

    const price = Number(product.price_zar ?? 0);
    if (price === 0) {
      setBuyingId(packId);
      const { error } = await supabase.rpc("claim_free_product", {
        p_product_id: product.id,
      });
      setBuyingId(null);
      if (error) {
        console.error("[pricing] free product claim failed", error);
        toast.error(supabaseErrorMessage(error, "Could not claim free class"));
        return;
      }
      toast.success(`${product.name} added to your account — book from Schedule`);
      return;
    }

    if (addonIds === undefined) {
      const offers = offersFor(product);
      if (offers.length > 0) {
        setUpsellPicked([]);
        setUpsell({ packId, offers });
        return;
      }
    }

    const usePts =
      typeof flowPointsState === "number" &&
      flowPointsState > 0 &&
      (useFlowPointsFor[packId] ?? false) &&
      product;
    const redemption = usePts
      ? maxPackFlowPointsRedemption(flowPointsState, Number(product.price_zar) || 0, conversionRate)
      : { flow_points_used: 0, flow_points_discount_zar: 0 };

    setBuyingId(packId);
    setCheckoutSlow(false);
    const origin = window.location.origin;
    const successQs = new URLSearchParams({
      pack_id: packId,
      profile_id: user.id,
      flow_points_used: String(redemption.flow_points_used),
      flow_points_discount_zar: String(redemption.flow_points_discount_zar),
    });
    // Came from a class's booking sheet: book that class once the pass is bought.
    if (search.class_id) {
      successQs.set("class_id", search.class_id);
      successQs.set("auto_book", "1");
    }
    const body: Record<string, unknown> = {
      pack_id: packId,
      profile_id: user.id,
      success_url: `${origin}/payment/success?${successQs.toString()}`,
      cancel_url: `${origin}/pricing`,
      promo_code: promoCode || undefined,
    };
    if (search.class_id) body.class_id = search.class_id;
    if (addonIds && addonIds.length > 0) body.addon_ids = addonIds;
    if (redemption.flow_points_used > 0) {
      body.flow_points_used = redemption.flow_points_used;
      body.flow_points_discount_zar = redemption.flow_points_discount_zar;
    }
    if (
      (openAccessUpgradeFor[packId] ?? false) &&
      positiveZar(product.upgrade_price_zar) != null &&
      product.access_scope !== "open_access"
    ) {
      body.open_access_upgrade = true;
    }

    const { data, error } = await supabase.functions.invoke("yoco-checkout", {
      body,
    });
    setBuyingId(null);

    if (error) {
      toast.error(error.message ?? "Checkout failed");
      setBuyingId(null);
      setCheckoutSlow(false);
      return;
    }

    const redirect =
      (data as { redirectUrl?: string; redirect_url?: string } | null)?.redirectUrl ??
      (data as { redirect_url?: string })?.redirect_url;
    if (!redirect || typeof redirect !== "string") {
      toast.error("No payment link returned");
      setBuyingId(null);
      setCheckoutSlow(false);
      return;
    }
    window.location.href = redirect;
  };

  // From the renewal pop-up on Home: start paying for that pack straight away, once.
  const renewStarted = useRef(false);
  useEffect(() => {
    const id = search.renew;
    if (!id || renewStarted.current || loading) return;
    if (!products.some((x) => x.id === id)) return;
    renewStarted.current = true;
    void buyNow(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search.renew, loading, products]);

  return (
    <AppShell>
      <div className="flex flex-1 flex-col bg-gradient-to-b from-[#f4f7f0] to-background dark:from-background dark:to-background">
        <header className="safe-top flex shrink-0 items-center gap-3 px-5 pt-4 pb-2">
          <button
            type="button"
            onClick={() => router.history.back()}
            aria-label="Back"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[#c5d4b8]/80 bg-card shadow-sm"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
        </header>

        <main className="flex-1 space-y-4 px-5 pb-8 pt-0 touch-pan-y">
          <div className="flex items-end justify-between gap-3">
            <h1 className="font-display text-2xl font-bold tracking-tight text-[#a3b693] dark:text-foreground">
              Buy A Pass
            </h1>
            <Link to="/gifts" className="inline-flex items-center gap-1 text-xs font-semibold text-[#5f7a52]">
              <Gift className="h-3.5 w-3.5" aria-hidden /> Your gifts
            </Link>
          </div>

          {loading ? (
            <div className="flex justify-center py-16">
              <Loader2
                className="h-8 w-8 animate-spin text-[#a3b693]"
                aria-label="Loading products"
              />
            </div>
          ) : sectionsToRender.length === 0 ? (
            <p className="py-12 text-center text-sm text-muted-foreground">
              No packs available yet.
            </p>
          ) : (
            <div className="space-y-3">
              {sectionsToRender.map(({ id: sectionId, title, caption, items }) => {
                const open = openSections[sectionId] ?? false;
                const panelId = `pricing-panel-${sectionId}`;
                const headerId = `pricing-header-${sectionId}`;

                return (
                  <div
                    key={sectionId}
                    className="rounded-2xl border border-[#c5d4b8]/70 bg-card shadow-sm dark:border-border"
                  >
                    <button
                      type="button"
                      id={headerId}
                      aria-expanded={open}
                      aria-controls={panelId}
                      onClick={() => toggleSection(sectionId)}
                      className="flex w-full items-center justify-between gap-3 rounded-2xl px-4 py-3.5 text-left transition-colors hover:bg-[#e8efe3]/60 active:bg-[#e8efe3]/80 dark:hover:bg-muted/40"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block font-display text-sm font-bold leading-snug text-[#a3b693] dark:text-foreground sm:text-base">
                          {title}
                        </span>
                        {caption ? (
                          <span className="mt-0.5 block text-xs font-normal leading-snug text-muted-foreground">
                            {caption}
                          </span>
                        ) : null}
                      </span>
                      <ChevronDown
                        className={cn(
                          "h-5 w-5 shrink-0 text-[#a3b693] transition-transform duration-200 dark:text-primary",
                          open && "rotate-180",
                        )}
                        aria-hidden
                      />
                    </button>
                    {open ? (
                      <div
                        id={panelId}
                        role="region"
                        aria-labelledby={headerId}
                        className="border-t border-[#c5d4b8]/50 bg-[#fafbf8]/80 px-3 py-4 dark:border-border dark:bg-card/50"
                      >
                        <ul className="flex flex-col gap-3">
                          {items.map((p) => {
                            const credits = creditsLine(p);
                            const priceN = Number(p.price_zar) || 0;
                            const pointsForFull =
                              priceN > 0 ? Math.ceil((priceN * 100) / conversionRate) : 0;
                            const usePts =
                              typeof flowPointsState === "number" &&
                              flowPointsState > 0 &&
                              (useFlowPointsFor[p.id] ?? false);
                            const redemption = usePts
                              ? maxPackFlowPointsRedemption(flowPointsState, priceN, conversionRate)
                              : { flow_points_used: 0, flow_points_discount_zar: 0 };
                            const memberPrice = positiveZar(p.member_price_zar);
                            const showMemberPrice = memberPrice != null && memberPrice < priceN;
                            const upgradePrice = positiveZar(p.upgrade_price_zar);
                            const isOpenAccess = p.access_scope === "open_access";
                            const canUpgrade = upgradePrice != null && !isOpenAccess;
                            const upgradeOn = canUpgrade && (openAccessUpgradeFor[p.id] ?? false);
                            // Display only — the checkout function computes the charged amount.
                            const afterPromo = priceN - promoDiscountZar(promoDetails, p, priceN);
                            const afterPoints = Math.max(
                              1,
                              afterPromo -
                                Math.min(redemption.flow_points_discount_zar, afterPromo),
                            );
                            const upgradeTotal = afterPoints + (upgradePrice ?? 0);
                            return (
                              <li
                                key={p.id}
                                className={cn(
                                  "rounded-xl border border-[#c5d4b8]/60 bg-card p-4 shadow-sm",
                                  "dark:border-border",
                                  p.is_continuous && cfBlockedUntil !== null && "opacity-55 grayscale",
                                )}
                              >
                                <div className="flex items-start justify-between gap-3">
                                  <h3 className="min-w-0 flex-1 truncate font-display text-base font-semibold leading-snug text-[#a3b693] dark:text-foreground">
                                    {p.name}
                                  </h3>
                                  <div className="shrink-0 text-right">
                                    <p className="font-display text-base font-bold tabular-nums text-[#a3b693] dark:text-foreground">
                                      {formatPriceZar(p.price_zar)}
                                    </p>
                                    {showMemberPrice ? (
                                      <p className="text-xs font-medium tabular-nums text-muted-foreground">
                                        Members: {formatPriceZar(memberPrice)}
                                      </p>
                                    ) : null}
                                  </div>
                                </div>
                                {isOpenAccess ? (
                                  <span className="mt-1.5 inline-flex items-center rounded-full border border-[#c5d4b8]/80 bg-[#e8efe3] px-2 py-0.5 text-[11px] font-semibold text-[#3d4f36] dark:border-border dark:bg-muted dark:text-foreground">
                                    Access to: Longkloof &amp; Green Point
                                  </span>
                                ) : null}
                                {credits ? (
                                  <p className="mt-1 text-sm font-medium text-[#a3b693] dark:text-primary">
                                    {credits}
                                  </p>
                                ) : null}
                                {pointsForFull > 0 ? (
                                  <p className="mt-1 text-xs text-muted-foreground">
                                    ≈{" "}
                                    <span className="font-semibold tabular-nums text-foreground">
                                      {pointsForFull.toLocaleString()}
                                    </span>{" "}
                                    Flow Points covers this pack at the current rate (100 pts = R
                                    {conversionRate}).
                                  </p>
                                ) : null}
                                {p.mat_included === true ? (
                                  <p className="mt-1 text-sm text-muted-foreground">
                                    Mat & towel included
                                  </p>
                                ) : null}
                                {p.shower_towel_included === true ? (
                                  <p className="mt-1 text-sm text-muted-foreground">
                                    Shower towels included
                                  </p>
                                ) : null}
                                {p.description ? (
                                  <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                                    {p.description}
                                  </p>
                                ) : null}
                                {canUpgrade ? (
                                  <div className="mt-3 flex items-center justify-between gap-3 rounded-lg border border-[#c5d4b8]/50 bg-[#fafbf8]/90 px-3 py-2.5 dark:border-border dark:bg-muted/30">
                                    <span className="text-sm font-medium text-foreground">
                                      Upgrade {formatPriceZar(upgradePrice)} for &ldquo;Access to: Longkloof &amp;
                                      Green Point&rdquo;
                                    </span>
                                    <Switch
                                      checked={upgradeOn}
                                      onCheckedChange={(v) =>
                                        setOpenAccessUpgradeFor((prev) => ({ ...prev, [p.id]: v }))
                                      }
                                      aria-label={`${p.name}: access to Longkloof and Green Point`}
                                    />
                                  </div>
                                ) : null}
                                {typeof flowPointsState === "number" && flowPointsState > 0 ? (
                                  <div className="mt-3 flex flex-col gap-2 rounded-lg border border-[#c5d4b8]/50 bg-[#fafbf8]/90 px-3 py-2.5 dark:border-border dark:bg-muted/30">
                                    <div className="flex items-center justify-between gap-3">
                                      <span className="text-sm font-medium text-foreground">
                                        Use Flow Points
                                      </span>
                                      <Switch
                                        checked={useFlowPointsFor[p.id] ?? false}
                                        onCheckedChange={(v) =>
                                          setUseFlowPointsFor((prev) => ({ ...prev, [p.id]: v }))
                                        }
                                        aria-label={`Use Flow Points for ${p.name}`}
                                      />
                                    </div>
                                    {usePts && redemption.flow_points_used > 0 ? (
                                      <p className="text-sm font-semibold text-[#3d4f36] dark:text-primary">
                                        R{redemption.flow_points_discount_zar.toFixed(2)} discount
                                        applied ({redemption.flow_points_used.toLocaleString()}{" "}
                                        points)
                                      </p>
                                    ) : usePts ? (
                                      <p className="text-xs text-muted-foreground">
                                        Not enough points for a discount on this price.
                                      </p>
                                    ) : null}
                                  </div>
                                ) : null}
                                <div className="mt-4 space-y-2">
                                  {p.is_continuous && cfBlockedUntil !== null ? (
                                    <p className="rounded-lg bg-muted/60 px-3 py-2 text-center text-xs text-muted-foreground">
                                      Continuous Flow pauses for 12 months after a break of more
                                      than a day.
                                      {cfBlockedUntil
                                        ? ` Available to you again from ${new Date(cfBlockedUntil).toLocaleDateString("en-ZA", { day: "numeric", month: "long", year: "numeric" })}.`
                                        : ""}
                                    </p>
                                  ) : null}
                                  <button
                                    type="button"
                                    disabled={buyingId !== null || (p.is_continuous === true && cfBlockedUntil !== null)}
                                    onClick={() => void buyNow(p.id)}
                                    className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-[#a3b693] px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-opacity hover:opacity-95 disabled:opacity-60 dark:bg-primary dark:text-primary-foreground"
                                  >
                                    {buyingId === p.id ? (
                                      <>
                                        <Loader2
                                          className="h-4 w-4 animate-spin shrink-0"
                                          aria-hidden
                                        />
                                        <span>Redirecting…</span>
                                      </>
                                    ) : upgradeOn ? (
                                      `Buy Now · ${formatPriceZar(upgradeTotal)}`
                                    ) : (
                                      "Buy Now"
                                    )}
                                  </button>
                                  {p.is_continuous !== true && Number(p.price_zar ?? 0) > 0 ? (
                                    <button
                                      type="button"
                                      disabled={buyingId !== null}
                                      onClick={() => {
                                        setGiftRecipient("");
                                        setGiftMessage("");
                                        setGiftFor({ id: p.id, name: p.name, price: Number(p.price_zar ?? 0) });
                                      }}
                                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-full border border-[#c5d4b8] px-4 py-2 text-xs font-semibold text-[#5f7a52] disabled:opacity-60"
                                    >
                                      <Gift className="h-3.5 w-3.5" aria-hidden /> Buy as a gift for a friend
                                    </button>
                                  ) : null}
                                  {buyingId === p.id ? (
                                    <p className="text-center text-xs text-muted-foreground">
                                      Redirecting to secure payment…
                                      {checkoutSlow ? (
                                        <span className="mt-1 block font-medium text-foreground">
                                          Still loading — please wait.
                                        </span>
                                      ) : null}
                                    </p>
                                  ) : null}
                                </div>
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}

          {flowPointsState === "loading" ? (
            <p className="text-sm text-muted-foreground">Loading Flow Points…</p>
          ) : flowPointsState === "guest" ? (
            <div className="rounded-2xl border border-[#c5d4b8]/70 bg-[#fafbf8] px-4 py-3 text-sm dark:border-border dark:bg-card/60">
              <span className="font-semibold text-[#3d4f36] dark:text-foreground">Flow Points</span>{" "}
              —{" "}
              <Link
                to="/auth"
                className="font-medium text-[#a3b693] underline-offset-2 hover:underline dark:text-primary"
              >
                Sign in
              </Link>{" "}
              to earn and redeem points on packs and memberships.
            </div>
          ) : (
            <div className="rounded-2xl border border-[#c5d4b8]/80 bg-gradient-to-r from-[#e8efe3] to-card px-4 py-3 shadow-sm dark:border-border dark:from-card dark:to-card">
              <p className="font-display text-lg font-bold tracking-tight text-[#3d4f36] dark:text-foreground">
                You have {flowPointsState.toLocaleString()} Flow Points
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                100 points = R{conversionRate} off at checkout (studio rate). Toggle “Use Flow
                Points” on a pack above to redeem.
              </p>
            </div>
          )}

          <div className="rounded-2xl border border-[#c5d4b8]/70 bg-card p-3 shadow-sm dark:border-border">
            <label
              htmlFor="promo-input"
              className="block text-[11px] font-bold uppercase tracking-[0.12em] text-[#a3b693] dark:text-foreground"
            >
              Promo code
            </label>
            <div className="mt-1.5 flex items-center gap-2">
              <input
                id="promo-input"
                value={promoInput}
                onChange={(e) => {
                  setPromoInput(e.target.value.toUpperCase());
                  setPromoStatus({ kind: "idle" });
                }}
                placeholder="Enter code"
                className="min-w-0 flex-1 rounded-lg border border-border bg-background px-3 py-2 font-mono text-sm uppercase outline-none focus:border-[#a3b693]"
              />
              <button
                type="button"
                onClick={async () => {
                  const code = promoInput.trim().toUpperCase();
                  if (!code) {
                    setPromoCode("");
                    setPromoDetails(null);
                    setPromoStatus({ kind: "idle" });
                    return;
                  }
                  const { data: promo } = await supabase
                    .from("promotions")
                    .select(
                      "id, code, discount_type, discount_value, applies_to, applies_section_ids, applies_class_types, applies_product_ids, max_uses, uses_count, valid_from, valid_until, is_active, verify_email_domains",
                    )
                    .eq("code", code)
                    .maybeSingle();
                  const p = promo as {
                    id: string;
                    verify_email_domains?: string[] | null;
                    code: string;
                    discount_type: string;
                    discount_value: number;
                    applies_to: string;
                    max_uses: number | null;
                    uses_count: number | null;
                    valid_from: string | null;
                    valid_until: string | null;
                    is_active: boolean;
                  } | null;
                  if (!p || !p.is_active) {
                    setPromoCode("");
                    setPromoDetails(null);
                    setPromoStatus({ kind: "invalid", message: "Code not found." });
                    return;
                  }
                  const now = Date.now();
                  if (p.valid_from && new Date(p.valid_from).getTime() > now) {
                    setPromoCode("");
                    setPromoDetails(null);
                    setPromoStatus({ kind: "invalid", message: "Code not yet valid." });
                    return;
                  }
                  if (p.valid_until && new Date(p.valid_until).getTime() < now) {
                    setPromoCode("");
                    setPromoDetails(null);
                    setPromoStatus({ kind: "invalid", message: "Code has expired." });
                    return;
                  }
                  if (p.max_uses != null && (p.uses_count ?? 0) >= p.max_uses) {
                    setPromoCode("");
                    setPromoDetails(null);
                    setPromoStatus({
                      kind: "invalid",
                      message: "Code has reached its usage limit.",
                    });
                    return;
                  }
                  const label =
                    p.discount_type === "percentage"
                      ? `${p.discount_value}% off`
                      : `R${Number(p.discount_value).toLocaleString("en-ZA")} off`;
                  const applyPromo = () => {
                    setPromoVerify(null);
                    setPromoCode(code);
                    setPromoDetails({
                      discount_type: p.discount_type,
                      discount_value: Number(p.discount_value) || 0,
                      applies_to: p.applies_to,
                      applies_section_ids: (p as PromoScope).applies_section_ids ?? [],
                      applies_class_types: (p as PromoScope).applies_class_types ?? [],
                      applies_product_ids: (p as PromoScope).applies_product_ids ?? [],
                    });
                    setPromoStatus({ kind: "valid", label });
                    toast.success(`Code applied — ${label}`);
                  };
                  const domains = (p.verify_email_domains ?? []).filter(Boolean);
                  if (domains.length > 0) {
                    const u = await getUser();
                    if (!u) {
                      setPromoCode("");
                      setPromoDetails(null);
                      setPromoStatus({ kind: "invalid", message: "Please sign in to use this code." });
                      return;
                    }
                    const { data: v } = await supabase
                      .from("promo_verifications")
                      .select("profile_id")
                      .eq("promotion_id", p.id)
                      .eq("profile_id", u.id)
                      .maybeSingle();
                    if (!v) {
                      setPromoCode("");
                      setPromoDetails(null);
                      setPromoStatus({ kind: "idle" });
                      setPromoVerify({ code, domains, step: "email", email: "", otp: "", busy: false, error: "", apply: applyPromo });
                      return;
                    }
                  }
                  applyPromo();
                }}
                className="shrink-0 rounded-lg bg-[#a3b693] px-4 py-2 text-sm font-semibold text-white hover:opacity-95"
              >
                Apply
              </button>
            </div>
            {promoStatus.kind === "valid" && (
              <p className="mt-1.5 text-xs font-medium text-[#a3b693] dark:text-primary">
                ✓ {promoStatus.label}
              </p>
            )}
            {promoStatus.kind === "invalid" && (
              <p className="mt-1.5 text-xs font-medium text-destructive">{promoStatus.message}</p>
            )}
            {promoVerify && (
              <div className="mt-3 space-y-2 rounded-xl border border-border bg-background p-3">
                <p className="text-sm font-semibold">Verify your work email</p>
                <p className="text-xs text-muted-foreground">
                  {promoVerify.code} is for {promoVerify.domains.map((d) => `@${d}`).join(" or ")} staff.{" "}
                  {promoVerify.step === "email"
                    ? "Enter your work email and we'll send you a 6-digit code."
                    : `We sent a code to ${promoVerify.email}. Enter it below.`}
                </p>
                {promoVerify.step === "email" ? (
                  <input
                    type="email"
                    inputMode="email"
                    autoComplete="email"
                    value={promoVerify.email}
                    onChange={(e) => setPromoVerify({ ...promoVerify, email: e.target.value, error: "" })}
                    placeholder={`name@${promoVerify.domains[0]}`}
                    className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-[#a3b693]"
                  />
                ) : (
                  <input
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    value={promoVerify.otp}
                    onChange={(e) =>
                      setPromoVerify({ ...promoVerify, otp: e.target.value.replace(/\D/g, ""), error: "" })
                    }
                    placeholder="123456"
                    className="w-full rounded-lg border border-border bg-background px-3 py-2 font-mono text-lg tracking-[0.3em] outline-none focus:border-[#a3b693]"
                  />
                )}
                {promoVerify.error && <p className="text-xs font-medium text-destructive">{promoVerify.error}</p>}
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={promoVerify.busy}
                    onClick={async () => {
                      const v = promoVerify;
                      setPromoVerify({ ...v, busy: true, error: "" });
                      const body =
                        v.step === "email"
                          ? { action: "send", code: v.code, email: v.email }
                          : { action: "confirm", code: v.code, otp: v.otp };
                      const { data, error } = await supabase.functions.invoke("promo-verify", { body });
                      const d = (data ?? {}) as { sent?: boolean; verified?: boolean; email?: string };
                      if (error || (!d.sent && !d.verified)) {
                        const msg = await edgeFunctionErrorMessage(error, data, "Please try again");
                        setPromoVerify({ ...v, busy: false, error: msg });
                        return;
                      }
                      if (d.verified) {
                        toast.success("Work email verified");
                        v.apply();
                        return;
                      }
                      setPromoVerify({ ...v, busy: false, step: "otp", email: d.email ?? v.email, otp: "" });
                    }}
                    className="rounded-lg bg-[#a3b693] px-4 py-2 text-sm font-semibold text-white hover:opacity-95 disabled:opacity-60"
                  >
                    {promoVerify.busy ? "Please wait…" : promoVerify.step === "email" ? "Send code" : "Verify"}
                  </button>
                  {promoVerify.step === "otp" && (
                    <button
                      type="button"
                      onClick={() => setPromoVerify({ ...promoVerify, step: "email", otp: "", error: "" })}
                      className="text-xs text-muted-foreground underline"
                    >
                      Change email or resend
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setPromoVerify(null)}
                    className="ml-auto text-xs text-muted-foreground underline"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>

          <p className="text-center text-xs text-muted-foreground">
            Questions?{" "}
            <button
              type="button"
              onClick={() => window.open(whatsappUrl, "_blank")}
              className="font-medium text-[#a3b693] underline-offset-2 hover:underline dark:text-primary"
            >
              Contact us on WhatsApp
            </button>
            .
          </p>
        </main>
      </div>

      <Dialog open={giftFor !== null} onOpenChange={(o) => !o && !giftBusy && setGiftFor(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Gift {giftFor?.name}</DialogTitle>
            <DialogDescription>
              You pay now. We give you a link to send your friend; they sign in or sign up and claim the pass.
              Its validity starts the day they claim it.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <label className="grid gap-1 text-sm">
              <span className="font-medium">Friend&apos;s name (optional)</span>
              <input
                value={giftRecipient}
                onChange={(e) => setGiftRecipient(e.target.value)}
                maxLength={80}
                className="h-10 rounded-md border border-input bg-background px-3 text-sm"
              />
            </label>
            <label className="grid gap-1 text-sm">
              <span className="font-medium">A message (optional)</span>
              <textarea
                value={giftMessage}
                onChange={(e) => setGiftMessage(e.target.value)}
                maxLength={300}
                rows={3}
                className="rounded-md border border-input bg-background px-3 py-2 text-sm"
              />
            </label>
          </div>
          <DialogFooter className="flex-col gap-2 sm:flex-row sm:justify-end">
            <button
              type="button"
              className="rounded-lg border border-border px-4 py-2 text-sm font-medium"
              disabled={giftBusy}
              onClick={() => setGiftFor(null)}
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={giftBusy}
              className="rounded-lg bg-[#a3b693] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
              onClick={() => void buyGift()}
            >
              {giftBusy ? "Redirecting…" : "Continue to payment"}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={upsell !== null} onOpenChange={(o) => !o && setUpsell(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Add to your purchase?</DialogTitle>
            <DialogDescription>
              Make every visit easier. Tick anything you&apos;d like to add.
            </DialogDescription>
          </DialogHeader>
          <ul className="space-y-2">
            {(upsell?.offers ?? []).map((a) => {
              const id = `upsell-${a.id}`;
              const picked = upsellPicked.includes(a.id);
              return (
                <li key={a.id}>
                  <label
                    htmlFor={id}
                    className={cn(
                      "flex cursor-pointer items-start gap-3 rounded-xl border p-3 text-sm transition-colors",
                      picked ? "border-[#a3b693] bg-[#e8efe3]/60" : "border-border",
                    )}
                  >
                    <Checkbox
                      id={id}
                      className="mt-0.5"
                      checked={picked}
                      onCheckedChange={(c) =>
                        setUpsellPicked((prev) =>
                          c === true ? [...new Set([...prev, a.id])] : prev.filter((x) => x !== a.id),
                        )
                      }
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold text-foreground">
                        Would you like to add {a.name}?
                      </span>
                      {a.description ? (
                        <span className="mt-0.5 block text-xs text-muted-foreground">
                          {a.description}
                        </span>
                      ) : null}
                    </span>
                    <span className="shrink-0 font-semibold tabular-nums">
                      {formatPriceZar(a.price_zar)}
                      <span className="block text-right text-[10px] font-normal text-muted-foreground">
                        per month
                      </span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
          <DialogFooter className="flex-col gap-2 sm:flex-row sm:justify-end">
            <button
              type="button"
              className="rounded-lg border border-border px-4 py-2 text-sm font-medium"
              onClick={() => {
                const packId = upsell?.packId;
                setUpsell(null);
                if (packId) void buyNow(packId, []);
              }}
            >
              No thanks
            </button>
            <button
              type="button"
              disabled={upsellPicked.length === 0}
              className="rounded-lg bg-[#a3b693] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
              onClick={() => {
                const packId = upsell?.packId;
                const picked = upsellPicked;
                setUpsell(null);
                if (packId) void buyNow(packId, picked);
              }}
            >
              Add and continue
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}
