import { describe, expect, it } from "vitest";
import { defaultPackQty, looksLikeScan, normalizeScan, packFormError, packPayload, remainingToPack, sumReceived } from "./cartonCore";

describe("cartonCore (web)", () => {
  it("فحص نموذج التعبئة", () => {
    expect(packFormError({ qty: "56", count: "2" })).toBeNull();
    expect(packFormError({ qty: "0", count: "2" })).toBe("qty");
    expect(packFormError({ qty: "5", count: "0" })).toBe("count");
    expect(packFormError({ qty: "5", count: "51" })).toBe("count");
    expect(packFormError({ qty: "1e3", count: "1" })).toBe("qty");
  });
  it("الحمولة والمسح", () => {
    expect(packPayload(7, { qty: "56", count: "2" })).toEqual({ workflowOrderId: 7, qty: 56, count: 2 });
    expect(normalizeScan("  ct-000001.abc \n")).toBe("CT-000001.ABC");
    expect(looksLikeScan("CT-000001.ABCDEFGHIJ")).toBe(true);
    expect(looksLikeScan("hello")).toBe(false);
  });
  it("المتبقي والافتراضي والمجاميع", () => {
    expect(remainingToPack({ qty: "100", packedPieces: 30 } as never)).toBe(70);
    expect(typeof defaultPackQty({ qty: "100", packedPieces: 30 } as never)).toBe("string");
    expect(sumReceived([{ id: 1, raw: "", tone: "ok", code: "CT-1", message: "", qty: "56" }, { id: 2, raw: "", tone: "bad", code: "x", message: "" }] as never)).toEqual({ cartons: 1, pieces: 56 });
  });
});
