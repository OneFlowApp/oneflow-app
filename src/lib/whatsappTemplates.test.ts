import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase", () => ({ supabase: {} }));

describe("free class WhatsApp messages", () => {
  it("fills in the name, guide, class, day and package", async () => {
    const { fillTemplate, FREE_CLASS_TEMPLATES, packageForClassType, whenLabel } =
      await import("@/lib/whatsappTemplates");
    const now = new Date("2027-01-02T07:00:00+02:00");
    expect(whenLabel("2027-01-01T09:00:00+02:00", now)).toBe("yesterday");
    expect(whenLabel("2027-01-02T06:00:00+02:00", now)).toBe("today");
    expect(whenLabel("2026-12-29T09:00:00+02:00", now)).toBe("on Tuesday");
    expect(whenLabel("2026-12-14T09:00:00+02:00", now)).toBe("on 14 Dec");
    expect(packageForClassType("reformer")).toBe("Reformer Kloof 4");
    expect(packageForClassType("wellzone")).toBe("Wellzone 1 Month");
    expect(packageForClassType("vinyasa")).toBe("On The Mat 1 Month");
    const msg = fillTemplate(FREE_CLASS_TEMPLATES[0].text, {
      first: "Sam",
      guide: "Jeanae",
      cls: "Reformer",
      when: "yesterday",
      pkg: "Reformer Kloof 4",
    });
    expect(msg).toContain("Hi Sam!");
    expect(msg).toContain("Jeanae's Reformer class yesterday");
    expect(msg).not.toMatch(/\{/);
  });
});
