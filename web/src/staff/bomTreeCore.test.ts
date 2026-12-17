// lesson:L10 — شجرة قائمة المواد: بناء الاستعلام والتحقق من الإدخال
import { describe, expect, it } from "vitest";
import { countKinds, explosionError, explosionPath, hasBlocking, ISSUE_COPY, type IssueCode, type TreeNodeDto } from "./bomTreeCore";
import { itemError, itemPayload } from "./recipesCore";

const N = (name: string, kind: TreeNodeDto["kind"], children: TreeNodeDto[] = []): TreeNodeDto => ({ recipeId: null, lineId: 1, name, kind, unit: "pcs", depth: 1, qty: 1, netQty: 1, scrapPct: 0, unitCostPiasters: 0, costPiasters: 0, children });

describe("استعلام الشجرة", () => {
  it("بيبني الرابط بالأرقام العربية والفاصلة", () => {
    expect(explosionPath(7, "١٠", "١٫٥")).toBe("/bom/7/explosion?qty=10&length=1.5");
    expect(explosionPath(7, "", "")).toBe("/bom/7/explosion");
  });
  it("بيرفض الكمية والطول الغلط", () => {
    expect(explosionError("0", "")).toBe("qty");
    expect(explosionError("abc", "")).toBe("qty");
    expect(explosionError("10", "-2")).toBe("length");
    expect(explosionError("10", "1.5")).toBeNull();
    expect(explosionError("", "")).toBeNull();
  });
});

describe("عدّ العقد والمشاكل", () => {
  it("بيعدّ الخامات والوسيط على كل المستويات", () => {
    const t = N("root", "product", [N("سلك", "wip", [N("نحاس", "raw"), N("عزل", "raw")]), N("بدن", "raw")]);
    expect(countKinds(t)).toEqual({ raw: 3, wip: 1 });
  });
  it("كل كود مشكلة ليه نص، والدورة مانعة", () => {
    const codes: IssueCode[] = ["CYCLE", "TOO_DEEP", "TOO_MANY_NODES", "WIP_NO_RECIPE", "NO_COST", "BAD_SCRAP", "LENGTH_REQUIRED", "UNKNOWN_RECIPE", "BAD_OUTPUT_QTY"];
    for (const c of codes) expect(ISSUE_COPY[c]).toBe(`bom.issue.${c}`);
    expect(hasBlocking([{ code: "CYCLE", recipeId: 1, lineId: 1, name: "x" }])).toBe(true);
    expect(hasBlocking([{ code: "NO_COST", recipeId: 1, lineId: 1, name: "x" }])).toBe(false);
  });
});

describe("حقول الهالك والكمية لكل متر في نموذج المكوّن", () => {
  const ok = { inventoryItemId: "7", materialName: "سلك", qty: "1", unit: "m", unitCost: "", isFeatured: false, featuredImageData: null };
  it("اختيارية وبتتحقق", () => {
    expect(itemError(ok)).toBeNull();
    expect(itemError({ ...ok, scrapPct: "10" })).toBeNull();
    expect(itemError({ ...ok, scrapPct: "95" })).toBe("scrapPct");
    expect(itemError({ ...ok, scrapPct: "-1" })).toBe("scrapPct");
    expect(itemError({ ...ok, qtyPerMeter: "2" })).toBeNull();
    expect(itemError({ ...ok, qtyPerMeter: "x" })).toBe("qtyPerMeter");
  });
  it("الحمولة: هالك 0 افتراضي، وكمية المتر null لو فاضية", () => {
    expect(itemPayload(ok)).toMatchObject({ scrapPct: "0", qtyPerMeter: null });
    expect(itemPayload({ ...ok, scrapPct: "٥", qtyPerMeter: "٢" })).toMatchObject({ scrapPct: "5", qtyPerMeter: "2" });
  });
});
