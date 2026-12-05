import { describe, expect, it } from "vitest";
import "../copy/guide3";
import "../copy/pageHelp";
import { t, type CopyKey } from "../copy";
import { SCREENS } from "./guideScreens";
import { currentPage, readActiveTabs, screenFor, tabHelpKeys } from "./pageHelpCore";
import type { NavResponse } from "./nav";

const nav = { departments: [{ id: "d", label: "المبيعات", subFunctions: [{ id: "s", label: "الأوامر", pages: [{ id: "sales-online", label: "أوامر الويب", href: "/v2/staff/sales" }] }] }] } as unknown as NavResponse;

describe("شرح الصفحة", () => {
  it("بيلاقي الصفحة الحالية وشاشة الدليل بتاعتها", () => {
    const p = currentPage(nav, "/staff/sales");
    expect(p?.pageId).toBe("sales-online");
    expect(screenFor(p?.pageId ?? null, "/staff/sales")?.id).toBe("sales");
    expect(currentPage(nav, "/staff/nowhere")).toBeNull();
    expect(currentPage(undefined, "/staff")).toBeNull();
  });
  it("صفحة المهام مش في القايمة بس ليها شرح", () => {
    expect(screenFor(null, "/staff/tasks")?.id).toBe("tasks");
    expect(screenFor(null, "/staff/xyz")).toBeNull();
  });
  it("مفاتيح التبويب: الخاص ثم العام", () => {
    expect(tabHelpKeys("ledger", "entries")).toEqual(["ph.tab.ledger.entries", "ph.tab.any.entries"]);
    expect(tabHelpKeys(null, "all")).toEqual(["ph.tab.any.all"]);
  });
  it("بيقرا التبويبات المختارة بس", () => {
    const el = (id: string | null, text: string) => ({ getAttribute: () => id, textContent: text });
    const root = { querySelectorAll: () => [el("orders", " الأوامر \n "), el(null, "x")] } as unknown as ParentNode;
    expect(readActiveTabs(root)).toEqual([{ id: "orders", label: "الأوامر" }]);
    expect(readActiveTabs(null)).toEqual([]);
  });
  it("كل شاشة ليها عنوان ووصف في الدليل", () => {
    for (const s of SCREENS.filter((x) => x.side === "staff")) {
      expect(t(`guide.sc.${s.id}.d` as CopyKey) !== `guide.sc.${s.id}.d`).toBe(true);
    }
  });
});
