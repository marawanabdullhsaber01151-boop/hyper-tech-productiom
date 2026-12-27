import { describe, expect, it } from "vitest";
import { assignError, assignPayload, cardActions, elapsedMin, finishError, finishPayload, machineIssue, netMin, splitMyCards, canHandover, handoverFormError, handoverPayload, handoverRemaining } from "./jobCardsCore";

const form = { batchId: "3", operationNo: "20", operationName: "", machineId: "5", workerId: "7", shiftCode: "", plannedQty: "100" };
describe("jobCardsCore (web)", () => {
  it("machineIssue: الحالة ثم المعايرة ثم الصيانة (استحقاق اليوم مقبول)", () => {
    const ok = { status: "available", calibrationDueDate: "2026-12-26", maintenanceDueDate: null };
    expect(machineIssue(ok, "2026-12-26")).toBeNull();
    expect(machineIssue(ok, "2026-12-27")).toBe("calibration");
    expect(machineIssue({ ...ok, status: "maintenance" }, "2026-12-26")).toBe("status");
    expect(machineIssue({ ...ok, calibrationDueDate: null, maintenanceDueDate: "2026-12-01" }, "2026-12-26")).toBe("maintenance");
  });
  it("assignError بالترتيب، والاسم مطلوب لما مفيش مسار بس", () => {
    expect(assignError(form, true)).toBeNull();
    expect(assignError(form, false)).toBe("name");
    expect(assignError({ ...form, batchId: "" }, true)).toBe("batch");
    expect(assignError({ ...form, operationNo: "0" }, true)).toBe("operation");
    expect(assignError({ ...form, machineId: "" }, true)).toBe("machine");
    expect(assignError({ ...form, workerId: "" }, true)).toBe("worker");
    expect(assignError({ ...form, plannedQty: "0" }, true)).toBe("qty");
    expect(assignError({ ...form, plannedQty: "1.2345" }, true)).toBe("qty");
  });
  it("assignPayload: الاسم بيتبعت من غير مسار بس", () => {
    expect(assignPayload({ ...form, operationName: "قطع" }, true)).not.toHaveProperty("operationName");
    expect(assignPayload({ ...form, operationName: "قطع", shiftCode: "A" }, false)).toMatchObject({ operationName: "قطع", shiftCode: "A", plannedQty: "100", machineId: 5 });
  });
  it("finishError وfinishPayload", () => {
    expect(finishError({ goodQty: "", scrapQty: "", reworkQty: "", scrapReasonCode: "" })).toBe("empty");
    expect(finishError({ goodQty: "5", scrapQty: "x", reworkQty: "", scrapReasonCode: "" })).toBe("qty");
    expect(finishError({ goodQty: "5", scrapQty: "1", reworkQty: "", scrapReasonCode: "" })).toBe("scrapReason");
    expect(finishError({ goodQty: "5", scrapQty: "1", reworkQty: "", scrapReasonCode: "flash" })).toBeNull();
    expect(finishPayload({ goodQty: "5", scrapQty: "", reworkQty: "", scrapReasonCode: "flash" })).toEqual({ goodQty: "5", scrapQty: "0", reworkQty: "0" });
    expect(finishPayload({ goodQty: "5", scrapQty: "2", reworkQty: "", scrapReasonCode: "flash" })).toMatchObject({ scrapReasonCode: "flash" });
  });
  it("elapsedMin وcardActions", () => {
    expect(elapsedMin("2026-12-26T08:00:00Z", "2026-12-26T09:30:00Z")).toBe(90);
    expect(elapsedMin(null, "2026-12-26T09:30:00Z")).toBeNull();
    expect(elapsedMin("2026-12-26T10:00:00Z", "2026-12-26T09:00:00Z")).toBeNull();
    expect(cardActions("assigned", false)).toEqual({ start: true, stop: false, resume: false, finish: false, cancel: false });
    expect(cardActions("running", true)).toEqual({ start: false, stop: true, resume: false, finish: true, cancel: true });
    expect(cardActions("done", true)).toEqual({ start: false, stop: false, resume: false, finish: false, cancel: false });
  });
  it("توقف مفتوح: استئناف بس، من غير إنهاء ولا إلغاء. والصافي", () => {
    expect(cardActions("running", true, 9)).toEqual({ start: false, stop: false, resume: true, finish: false, cancel: false });
    expect(netMin(90, 20)).toBe(70);
    expect(netMin(10, 20)).toBe(0);
    expect(netMin(null, 5)).toBeNull();
  });
  it("splitMyCards: الشغّال الأول، المتوزّع بالأقدم، آخر 5 خلصوا، والملغي مخفي", () => {
    const c = (id: number, status: "assigned" | "running" | "done" | "cancelled") => ({ id, status, goodQty: "0.000", handedQty: "0.000", shiftClosureId: null }) as never;
    const r = splitMyCards([c(9, "assigned"), c(3, "assigned"), c(5, "running"), c(1, "done"), c(2, "done"), c(4, "done"), c(6, "done"), c(7, "done"), c(8, "done"), c(10, "cancelled")]);
    expect(r.active.map((x) => x.id)).toEqual([5]);
    expect(r.next.map((x) => x.id)).toEqual([3, 9]);
    expect(r.recent.map((x) => x.id)).toEqual([8, 7, 6, 4, 2]);
  });
  it("التسليم: المتبقي، وcanHandover مقفول بعد الإقفال أو لما كله اتسلّم", () => {
    const c = { status: "done", goodQty: "10.000", handedQty: "4.000", shiftClosureId: null } as const;
    expect(handoverRemaining(c)).toBe("6.000");
    expect(canHandover(c)).toBe(true);
    expect(canHandover({ ...c, shiftClosureId: 2 })).toBe(false);
    expect(canHandover({ ...c, handedQty: "10.000" })).toBe(false);
    expect(canHandover({ ...c, status: "running" } as never)).toBe(false);
  });
  it("handoverFormError بالترتيب + handoverPayload", () => {
    expect(handoverFormError({ warehouseId: "", qty: "1" }, 5000)).toBe("warehouse");
    expect(handoverFormError({ warehouseId: "3", qty: "0" }, 5000)).toBe("qty");
    expect(handoverFormError({ warehouseId: "3", qty: "1.2345" }, 5000)).toBe("qty");
    expect(handoverFormError({ warehouseId: "3", qty: "5.001" }, 5000)).toBe("exceeds");
    expect(handoverFormError({ warehouseId: "3", qty: "5" }, 5000)).toBeNull();
    expect(handoverPayload({ warehouseId: "3", qty: " 5 ", notes: " " })).toEqual({ warehouseId: 3, qty: "5" });
  });
});
