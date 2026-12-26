// lesson:L27
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildPareto } from "./lib/scrapParetoCore";

const labels = new Map([["flash", "زوائد"], ["short_shot", "تعبئة ناقصة"], ["other", "أخرى"]]);
const e = (reasonCode: string, qty: string) => ({ reasonCode, qty });

describe("scrapParetoCore — باريتو الهالك (L27)", () => {
  it("بيرتّب تنازليًا ويجمّع نفس السبب والتراكمي بينتهي على 100% بالظبط", () => {
    const { rows, totalQty } = buildPareto([e("flash", "10"), e("other", "5"), e("short_shot", "20"), e("flash", "5")], labels);
    expect(totalQty).toBe("40.000");
    expect(rows.map((r) => r.reasonCode)).toEqual(["short_shot", "flash", "other"]);
    expect(rows[1]).toMatchObject({ qty: "15.000", count: 2, pctX100: 3750 });
    expect(rows.at(-1)!.cumPctX100).toBe(10000);
  });
  it("التقريب مش بيكسر التراكمي (3 أسباب متساوية)", () => {
    const { rows } = buildPareto([e("flash", "1"), e("short_shot", "1"), e("other", "1")], labels);
    expect(rows.map((r) => r.pctX100)).toEqual([3333, 3333, 3333]);
    expect(rows.at(-1)!.cumPctX100).toBe(10000);
  });
  it("الأساسيون: الصف اللي قبله تراكمي أقل من 80%", () => {
    const { rows } = buildPareto([e("flash", "70"), e("short_shot", "20"), e("other", "10")], labels);
    expect(rows.map((r) => r.vital)).toEqual([true, true, false]);
  });
  it("فاضي أو كميات صفرية = مفيش صفوف، والسبب المجهول يظهر بكوده", () => {
    expect(buildPareto([], labels)).toEqual({ rows: [], totalQty: "0.000" });
    expect(buildPareto([e("zzz", "2")], labels).rows[0]!.label).toBe("zzz");
  });
  it("حراسة: المسارات والهجرة وربط الهالك بالسبب", () => {
    const route = readFileSync("src/routes/production-execution.ts", "utf8");
    expect(readFileSync("src/lib/operationConfirm.ts", "utf8")).toContain("requireScrapReason(tx, scrapReasonCode)");
    expect(route).toContain("requireScrapReason(tx, data.reasonCode)");
    expect(route).toContain("/production-execution/scrap-pareto");
    expect(route).toContain("SCRAP_REASON_OTHER_LOCKED");
    const sql = readFileSync("migrations/0135_scrap_reasons.sql", "utf8");
    expect(sql).toContain("production_scrap_entries_qty_ck");
    expect(sql).toContain("REFERENCES \"production_scrap_reasons\"(\"code\")");
    expect(sql).toContain("('other', 'أخرى', 999)");
  });
});
