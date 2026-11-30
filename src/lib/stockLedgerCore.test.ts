import { describe, expect, it } from "vitest";
import { checkEntry } from "./ledgerCore";
import { lineTotalCents } from "./money";
import {
  STOCK_ACCOUNT_BY_KIND, STOCK_VARIANCE_ACCOUNT, adjustmentAccountCodes, adjustmentEntry, countAdjustment, reclassAccountCodes, reclassEntry, stockAccountOfKind, valueQuantities,
} from "./stockLedgerCore";

const IDS = new Map<string, number>([["1150", 11], ["1160", 12], ["1170", 13], [STOCK_VARIANCE_ACCOUNT, 51]]);
const ACCOUNTS = new Map([
  [11, { id: 11, code: "1150", name: "خام", type: "asset" as const, normalSide: "debit" as const, isPostable: true, isActive: true }],
  [12, { id: 12, code: "1160", name: "تحت", type: "asset" as const, normalSide: "debit" as const, isPostable: true, isActive: true }],
  [13, { id: 13, code: "1170", name: "تام", type: "asset" as const, normalSide: "debit" as const, isPostable: true, isActive: true }],
  [51, { id: 51, code: "5160", name: "فروق", type: "expense" as const, normalSide: "debit" as const, isPostable: true, isActive: true }],
]);

describe("حساب المخزون لكل نوع", () => {
  it("كل نوع له حساب، والنوع المجهول بيرجع للخام", () => {
    expect(STOCK_ACCOUNT_BY_KIND).toEqual({ raw: "1150", wip: "1160", finished: "1170" });
    expect(stockAccountOfKind("wip")).toBe("1160");
    expect(stockAccountOfKind("???")).toBe("1150");
  });
});

describe("تقييم الكميات بمتوسط التكلفة", () => {
  it("بيجمع كمية × تكلفة بتقريب مرة لكل سطر", () => {
    expect(valueQuantities([{ qty: "10", unitCost: "2.5" }, { qty: "3", unitCost: "1.3333" }], lineTotalCents)).toEqual({ cents: 2500n + 400n, unvalued: 0 });
  });
  it("الصنف من غير تكلفة مابيتقيّدش بصفر وبيتعدّ غير مقيَّم، والكمية الصفر متتحسبش", () => {
    const r = valueQuantities([{ qty: "5", unitCost: "0" }, { qty: "5", unitCost: null }, { qty: "0", unitCost: "9" }, { qty: "2", unitCost: "4" }], lineTotalCents);
    expect(r).toEqual({ cents: 800n, unvalued: 2 });
  });
});

describe("قيد إعادة التصنيف (خام ← تحت تشغيل ← تام)", () => {
  it("خام→تحت تشغيل: مدين 1160 دائن 1150 بنفس القيمة، والقيد متوازن وصالح", () => {
    const lines = reclassEntry("raw", "wip", 12345n, IDS, "TRF-1")!;
    expect(lines).toEqual([{ accountId: 12, debit: "123.45", memo: "TRF-1" }, { accountId: 11, credit: "123.45", memo: "TRF-1" }]);
    expect(checkEntry({ entryDate: "2026-11-30", description: "قيد اختبار", lines }, ACCOUNTS).issues).toEqual([]);
  });
  it("تحت تشغيل→تام: مدين 1170 دائن 1160. وتحت تشغيل→خام بالعكس", () => {
    expect(reclassEntry("wip", "finished", 100n, IDS, "m")![0]!.accountId).toBe(13);
    expect(reclassEntry("wip", "raw", 100n, IDS, "m")![0]!.accountId).toBe(11);
  });
  it("نفس النوع أو قيمة صفر/سالبة = من غير قيد (إعادة التصنيف مفيهاش أثر على الأرباح)", () => {
    expect(reclassEntry("raw", "raw", 500n, IDS, "m")).toBeNull();
    expect(reclassEntry("raw", "wip", 0n, IDS, "m")).toBeNull();
    expect(reclassEntry("raw", "wip", -5n, IDS, "m")).toBeNull();
  });
  it("الحسابات المطلوبة بالترتيب الصح", () => {
    expect(reclassAccountCodes("raw", "wip")).toEqual(["1150", "1160"]);
    expect(adjustmentAccountCodes("finished")).toEqual(["1170", "5160"]);
  });
});

describe("تسوية الجرد", () => {
  it("بتحسب الزيادة والعجز من لقطة التكلفة المعتمدة", () => {
    const adj = countAdjustment([
      { systemQty: "10", countedQty: "9", unitCost: "25" },
      { systemQty: "4", countedQty: "6", unitCost: "10" },
      { systemQty: "7", countedQty: "7", unitCost: "99" },
      { systemQty: "3", countedQty: null, unitCost: "99" },
      { systemQty: "1", countedQty: "2", unitCost: "0" },
    ], lineTotalCents);
    expect(adj).toEqual({ gainCents: 2000n, lossCents: 2500n, unvalued: 1 });
  });
  it("صافي عجز: مدين فروق الجرد دائن المخزون. صافي زيادة بالعكس. والصافي صفر من غير قيد", () => {
    const loss = adjustmentEntry("raw", { gainCents: 2000n, lossCents: 2500n }, IDS, "CNT-1")!;
    expect(loss).toEqual([{ accountId: 51, debit: "5.00", memo: "CNT-1" }, { accountId: 11, credit: "5.00", memo: "CNT-1" }]);
    const gain = adjustmentEntry("wip", { gainCents: 900n, lossCents: 100n }, IDS, "CNT-2")!;
    expect(gain).toEqual([{ accountId: 12, debit: "8.00", memo: "CNT-2" }, { accountId: 51, credit: "8.00", memo: "CNT-2" }]);
    expect(adjustmentEntry("raw", { gainCents: 500n, lossCents: 500n }, IDS, "m")).toBeNull();
  });
  it("كل قيد تسوية بيعدّي فحص التوازن والحسابات", () => {
    for (const [g, l] of [[0n, 1n], [1n, 0n], [123456n, 99n], [5n, 123456n]] as const) {
      const lines = adjustmentEntry("finished", { gainCents: g, lossCents: l }, IDS, "x")!;
      expect(checkEntry({ entryDate: "2026-11-30", description: "قيد اختبار", lines }, ACCOUNTS).issues).toEqual([]);
    }
  });
});
