import { describe, expect, it } from "vitest";
import { WIP_ORDER_CREATE_ROLES, ORDER_CREATE_ROLES, checkInternalOrder, customerSellableItemType, deliveryTypeAllowed } from "./orderIntakeCore";

describe("أمر إنتاج داخلي لمنتج وسيط", () => {
  const today = "2026-12-06";
  it("بيقبل كمية موجبة وتاريخ النهارده أو بعده من غير اسم عميل", () => {
    expect(checkInternalOrder({ qty: "10.5", neededBy: "2026-12-06" }, today)).toEqual({ ok: true });
  });
  it("بيرفض الكمية الغلط والتاريخ الغلط والماضي", () => {
    for (const qty of ["", "0", "-1", "1.2345", "abc"]) expect(checkInternalOrder({ qty, neededBy: "2026-12-10" }, today)).toMatchObject({ ok: false, code: "QTY_INVALID" });
    expect(checkInternalOrder({ qty: "1", neededBy: "2026-02-30" }, today)).toMatchObject({ ok: false, code: "DATE_INVALID" });
    expect(checkInternalOrder({ qty: "1", neededBy: "2026-12-05" }, today)).toMatchObject({ ok: false, code: "DATE_IN_PAST" });
  });
  it("الداخلي بيتسلّم للمخزن بس، وأمر العميل زي ما هو", () => {
    expect(deliveryTypeAllowed("internal_wip", "warehouse")).toBe(true);
    expect(deliveryTypeAllowed("internal_wip", "customer")).toBe(false);
    expect(deliveryTypeAllowed("customer", "customer")).toBe(true);
    expect(deliveryTypeAllowed("customer", "warehouse")).toBe(true);
  });
  it("الوسيط مش للبيع، والباقي (والوصفة غير المربوطة) للبيع", () => {
    expect(customerSellableItemType("wip")).toBe(false);
    expect(customerSellableItemType("finished_good")).toBe(true);
    expect(customerSellableItemType(null)).toBe(true);
    expect(customerSellableItemType(undefined)).toBe(true);
  });
  it("أدوار الإنشاء الداخلي هي التشغيل والإنتاج والإدارة، مش الموارد البشرية", () => {
    expect([...WIP_ORDER_CREATE_ROLES].sort()).toEqual(["chairman", "executive_manager", "operations_manager", "production_manager"]);
    expect(WIP_ORDER_CREATE_ROLES.some((r) => r.startsWith("hr"))).toBe(false);
    expect(ORDER_CREATE_ROLES).toContain("hr");
  });
});
