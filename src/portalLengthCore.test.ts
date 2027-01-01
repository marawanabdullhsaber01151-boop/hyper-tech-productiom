import { describe, expect, it } from "vitest";
import { lengthMilli, lengthText, normalizeLengths, portalLengthError } from "./lib/portalLengthCore";

describe("portalLengthCore (ADR 0091)", () => {
  it("lengthMilli بصحيح عشري ثابت", () => {
    expect(lengthMilli("1.5")).toBe(1500);
    expect(lengthMilli("3")).toBe(3000);
    expect(lengthMilli("0.125")).toBe(125);
    expect(lengthMilli("0")).toBeNull();
    expect(lengthMilli("-2")).toBeNull();
    expect(lengthMilli("1.2345")).toBeNull();
    expect(lengthMilli("abc")).toBeNull();
    expect(lengthText(1500)).toBe("1.500");
  });
  it("فيه أطوال متاحة: الطول إجباري ومن القايمة بس (1.5 = 1.500)", () => {
    const off = ["1.500", "3.000", "5.000"];
    expect(portalLengthError(off, null)?.code).toBe("LENGTH_REQUIRED");
    expect(portalLengthError(off, "")?.code).toBe("LENGTH_REQUIRED");
    expect(portalLengthError(off, "4")?.code).toBe("LENGTH_NOT_OFFERED");
    expect(portalLengthError(off, "x")?.code).toBe("LENGTH_INVALID");
    expect(portalLengthError(off, "1.5")).toBeNull();
    expect(portalLengthError(off, "3")).toBeNull();
  });
  it("مفيش أطوال متاحة: من غير طول تمام، وطول مبعوت يترفض", () => {
    expect(portalLengthError([], null)).toBeNull();
    expect(portalLengthError([], "2")?.code).toBe("LENGTH_NOT_OFFERED");
  });
  it("normalizeLengths: ترتيب وإزالة تكرار ورفض الصفر", () => {
    expect(normalizeLengths(["5", "1.5", "1.500", "3"])).toEqual({ ok: true, lengths: ["1.500", "3.000", "5.000"] });
    expect(normalizeLengths(["0"]).ok).toBe(false);
    expect(normalizeLengths([]) ).toEqual({ ok: true, lengths: [] });
  });
});
