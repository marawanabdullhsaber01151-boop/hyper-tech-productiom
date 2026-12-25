import { describe, expect, it } from "vitest";
import { VAR_TONE, hasAttention, pctLabel, type VarRow } from "./materialVarianceCore";
const row = (status: VarRow["status"]): VarRow => ({ inventoryItemId: 1, materialName: "x", unit: "م", requestedQty: "1", issuedQty: "1", returnedQty: "0", netQty: "1", pendingQty: "0", varianceQty: "0", variancePctX100: 0, status, costVariance: null });
describe("materialVarianceCore (web)", () => {
  it("pctLabel", () => {
    expect(pctLabel(null)).toBe("");
    expect(pctLabel(1250)).toBe("+12.5");
    expect(pctLabel(-500)).toBe("-5");
    expect(pctLabel(0)).toBe("0");
    expect(pctLabel(1205)).toBe("+12.05");
  });
  it("hasAttention: زيادة أو خارج الوصفة بس", () => {
    expect(hasAttention([row("ok"), row("under"), row("pending")])).toBe(false);
    expect(hasAttention([row("over")])).toBe(true);
    expect(hasAttention([row("unplanned")])).toBe(true);
  });
  it("كل حالة ليها لون", () => {
    for (const s of ["over", "unplanned", "under", "ok", "pending"] as const) expect(VAR_TONE[s]).toBeTruthy();
  });
});
