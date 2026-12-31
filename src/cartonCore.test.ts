import { describe, expect, it } from "vitest";
import { cartonCodeOf, cartonMac, cartonPayload, cartonTally, expectedWarehouseKind, packError, parseCartonScan, receiveError, verifyCartonScan, voidCartonError } from "./lib/cartonCore";

const KEY = "k".repeat(40);
describe("cartonCore", () => {
  it("الكود والتوقيع ثابتين ومتأثرين بالمفتاح والكود", () => {
    expect(cartonCodeOf(123)).toBe("CT-000123");
    expect(cartonMac("CT-000123", KEY)).toBe(cartonMac("CT-000123", KEY));
    expect(cartonMac("CT-000123", KEY)).toMatch(/^[0-9A-HJKMNP-TV-Z]{10}$/);
    expect(cartonMac("CT-000124", KEY)).not.toBe(cartonMac("CT-000123", KEY));
    expect(cartonMac("CT-000123", "z".repeat(40))).not.toBe(cartonMac("CT-000123", KEY));
  });
  it("المسح: يقبل مسافات وحروف صغيرة، ويرفض التزوير والتنسيق الغلط", () => {
    const p = cartonPayload("CT-000007", KEY);
    expect(verifyCartonScan(` ${p.toLowerCase()} \n`, KEY)).toEqual({ ok: true, code: "CT-000007" });
    expect(verifyCartonScan("CT-000007.AAAAAAAAAA", KEY)).toEqual({ ok: false, problem: "SIGNATURE" });
    expect(verifyCartonScan(p.replace("CT-000007", "CT-000008"), KEY)).toEqual({ ok: false, problem: "SIGNATURE" });
    for (const bad of ["", "CT-7.ABC", "hello", null, 5, "CT-000007"]) expect(verifyCartonScan(bad, KEY)).toEqual({ ok: false, problem: "FORMAT" });
    expect(parseCartonScan("CT-000007.0123456789")).not.toBeNull();
  });
  it("packError: المرحلة، العدد، التجاوز بالسماح", () => {
    const ok = { orderStatus: "in_production", qty: 12, count: 2, orderQty: "100.000", packedPieces: 0, tolerancePct: 10 };
    expect(packError(ok)).toBeNull();
    expect(packError({ ...ok, orderStatus: "held" })?.code).toBe("ORDER_NOT_PACKABLE");
    expect(packError({ ...ok, orderStatus: "cancelled" })?.code).toBe("ORDER_NOT_PACKABLE");
    for (const qty of [0, -1, 1.5, 100001, "abc"]) expect(packError({ ...ok, qty })?.code).toBe("QTY_INVALID");
    for (const count of [0, 51, 1.2]) expect(packError({ ...ok, count })?.code).toBe("COUNT_INVALID");
    expect(packError({ ...ok, qty: 56, count: 2 })?.code).toBe("PACK_EXCEEDS_ORDER");
    expect(packError({ ...ok, qty: 55, count: 2, tolerancePct: 0 })?.code).toBe("PACK_EXCEEDS_ORDER");
    expect(packError({ ...ok, qty: 55, count: 2 })).toBeNull(); // 110 = الأمر 100 + سماح 10%
    expect(packError({ ...ok, qty: 11, count: 1, packedPieces: 100 })?.message).toContain("10 قطعة");
  });
  it("receiveError: حالة الكرتونة، مرحلة الأمر، ونوع المخزن حسب نوع الأمر", () => {
    const base = { status: "packed", orderStatus: "in_production", orderKind: "customer", warehouse: { active: true, kind: "finished" } };
    expect(receiveError(base)).toBeNull();
    expect(receiveError({ ...base, status: "received" })?.code).toBe("CARTON_ALREADY_RECEIVED");
    expect(receiveError({ ...base, status: "voided" })?.code).toBe("CARTON_VOIDED");
    expect(receiveError({ ...base, orderStatus: "cancelled" })?.code).toBe("ORDER_NOT_RECEIVABLE");
    expect(receiveError({ ...base, warehouse: null })?.code).toBe("WAREHOUSE_NOT_FOUND");
    expect(receiveError({ ...base, warehouse: { active: false, kind: "finished" } })?.code).toBe("WAREHOUSE_INACTIVE");
    expect(receiveError({ ...base, warehouse: { active: true, kind: "raw" } })?.code).toBe("WAREHOUSE_KIND_INVALID");
    expect(receiveError({ ...base, warehouse: { active: true, kind: "wip" } })?.code).toBe("WAREHOUSE_KIND_INVALID");
    expect(receiveError({ ...base, orderKind: "internal_wip", warehouse: { active: true, kind: "wip" } })).toBeNull();
    expect(expectedWarehouseKind("internal_wip")).toBe("wip");
  });
  it("voidCartonError: معبّأة بس وبسبب", () => {
    expect(voidCartonError({ status: "packed", reason: "غلط" })).toBeNull();
    expect(voidCartonError({ status: "packed", reason: " x " })?.code).toBe("REASON_REQUIRED");
    expect(voidCartonError({ status: "received", reason: "غلط عد" })?.code).toBe("CARTON_NOT_PACKED");
    expect(voidCartonError({ status: "voided", reason: "غلط عد" })?.code).toBe("CARTON_NOT_PACKED");
  });
  it("cartonTally: الملغي مش بيتعدّ", () => {
    expect(cartonTally([{ status: "received", qty: "12.000" }, { status: "packed", qty: "12.000" }, { status: "voided", qty: "12.000" }])).toEqual({ packedPieces: 24, receivedPieces: 12, waitingPieces: 12, cartons: 2, receivedCartons: 1 });
  });
});
