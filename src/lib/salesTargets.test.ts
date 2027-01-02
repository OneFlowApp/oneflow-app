import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase", () => ({ supabase: {} }));
import { groupCreditSales } from "@/lib/salesCounting";
import {
  mondayOf,
  monthInfo,
  perDay,
  tally,
  weeklyTarget,
  type TargetLine,
} from "@/lib/salesTargets";
import { canOpenAdminPage } from "@/lib/roleAccess";

const START = "2026-12-01T00:00:00.000Z";
const END = "2026-12-31T21:59:59.999Z";

describe("groupCreditSales (Reports rules)", () => {
  it("counts one sale per Yoco payment, skips comps, assigned and De Waterkant", () => {
    const base = {
      profile_id: "u1",
      product_name: "X",
      amount_paid_zar: 100,
      products: { price_zar: 100 },
    };
    const rows = [
      {
        ...base,
        id: "a",
        product_id: "p1",
        yoco_payment_id: "p_abc123",
        purchased_at: "2026-12-05T08:00:00Z",
        created_at: "2026-12-05T08:00:00Z",
      },
      {
        ...base,
        id: "b",
        product_id: "p1",
        yoco_payment_id: "p_abc123",
        purchased_at: "2026-12-05T08:00:00Z",
        created_at: "2026-12-05T08:00:00Z",
      },
      {
        ...base,
        id: "c",
        product_id: "p2",
        yoco_payment_id: "manual_studio",
        purchased_at: null,
        created_at: "2026-12-06T08:00:00Z",
      },
      {
        ...base,
        id: "d",
        product_id: "p3",
        yoco_payment_id: "manual_assignment",
        purchased_at: null,
        created_at: "2026-12-06T08:00:00Z",
      },
      {
        ...base,
        id: "e",
        product_id: "p3",
        yoco_payment_id: "manual_green_point",
        purchased_at: null,
        created_at: "2026-12-06T08:00:00Z",
      },
      {
        ...base,
        id: "f",
        product_id: "p3",
        yoco_payment_id: "welcome_comp",
        purchased_at: null,
        created_at: "2026-12-06T08:00:00Z",
      },
    ];
    const sales = groupCreditSales(rows, START, END);
    expect(sales.map((s) => s.product_id).sort()).toEqual(["p1", "p2"]);
  });
});

describe("tally", () => {
  const lines: TargetLine[] = [
    {
      product_id: "otm",
      target: 74,
      line_kind: "package",
      drop_in_room: null,
      push_first: true,
      sort: 1,
    },
    {
      product_id: "ref_drop",
      target: 60,
      line_kind: "drop_in",
      drop_in_room: "reformer",
      push_first: false,
      sort: 8,
    },
  ];
  it("counts aliases as the target package, desk singles as drop ins, the rest as other", () => {
    const t = tally(
      lines,
      new Map([["otm_cont", "otm"]]),
      {
        sales: [
          { productId: "otm", dateKey: "2027-01-02" },
          { productId: "otm_cont", dateKey: "2027-01-03" },
          { productId: "ref_drop", dateKey: "2027-01-03" },
          { productId: "something_else", dateKey: "2027-01-03" },
          { productId: "otm", dateKey: "2026-12-31" },
        ],
        deskSingles: [
          { room: "reformer", dateKey: "2027-01-04" },
          { room: "mat", dateKey: "2027-01-04" },
        ],
      },
      "2027-01-01",
      "2027-01-31",
    );
    expect(t.byProduct.get("otm")).toBe(2);
    expect(t.byProduct.get("ref_drop")).toBe(2);
    expect(t.other).toBe(1);
  });
});

describe("maths", () => {
  it("per day rounds up and never goes below 0", () => {
    expect(perDay(74, 0, 31)).toBe(3);
    expect(perDay(74, 80, 10)).toBe(0);
  });
  it("weekly target = month × 7 / days, rounded", () => {
    expect(weeklyTarget(74, 31)).toBe(17);
    expect(weeklyTarget(205, 31)).toBe(46);
  });
  it("weeks start on Monday", () => {
    expect(mondayOf("2027-01-03")).toBe("2026-12-28"); // Sunday
    expect(mondayOf("2027-01-04")).toBe("2027-01-04"); // Monday
  });
  it("month info", () => {
    expect(monthInfo("2027-02")).toEqual({ first: "2027-02-01", last: "2027-02-28", days: 28 });
  });
});

describe("access", () => {
  it("management can open Sales target but not Set targets; directors both; marketing neither", () => {
    const mgmt = { role: "management", secondary_roles: [] };
    expect(canOpenAdminPage(mgmt, "/admin/sales")).toBe(true);
    expect(canOpenAdminPage(mgmt, "/admin/targets")).toBe(false);
    const dir = { role: "director", secondary_roles: [] };
    expect(canOpenAdminPage(dir, "/admin/targets")).toBe(true);
    const mkt = { role: "marketing", secondary_roles: [] };
    expect(canOpenAdminPage(mkt, "/admin/sales")).toBe(false);
    expect(canOpenAdminPage(mkt, "/admin/targets")).toBe(false);
    expect(canOpenAdminPage({ role: "front_desk", secondary_roles: [] }, "/admin/sales")).toBe(
      false,
    );
  });
});

describe("sortGroupPeople", () => {
  it("puts not contacted first (latest visit first), then contacted, then bought", async () => {
    const { sortGroupPeople } = await import("@/lib/salesTargets");
    const base = {
      full_name: null,
      phone: null,
      signed_up_at: null,
      contacted_by_name: null,
      contacted_by: null,
      bought_name: null,
      sold_online: null,
      credit_name: null,
      counts: false,
    };
    const out = sortGroupPeople([
      {
        ...base,
        profile_id: "bought",
        last_visit_at: "2026-12-01",
        contacted_at: null,
        bought_at: "2027-01-02",
      },
      {
        ...base,
        profile_id: "contacted",
        last_visit_at: "2026-12-20",
        contacted_at: "2027-01-02",
        bought_at: null,
      },
      {
        ...base,
        profile_id: "old",
        last_visit_at: "2026-10-01",
        contacted_at: null,
        bought_at: null,
      },
      {
        ...base,
        profile_id: "recent",
        last_visit_at: "2026-11-25",
        contacted_at: null,
        bought_at: null,
      },
    ]);
    expect(out.map((p) => p.profile_id)).toEqual(["recent", "old", "contacted", "bought"]);
  });
});
