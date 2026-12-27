import { describe, expect, it } from "vitest";
import { closureGate, closureTotals, handoverError, handoverWarehouseError, parseMilli, unhandedCards, type ClosureCard } from "./lib/shiftClosureCore";

const card = (o: Partial<ClosureCard> = {}): ClosureCard => ({ id: 1, cardNumber: "JC-000001", goodQty: "10.000", scrapQty: "1.000", reworkQty: "0.000", handedMilli: 0, stoppageMinutes: 5, ...o });
describe("shiftClosureCore", () => {
  it("parseMilli: يقبل لحد 3 منازل ويرفض السالب والحروف والمنازل الزايدة", () => {
    expect(parseMilli("1.5")).toBe(1500);
    expect(parseMilli(2)).toBe(2000);
    for (const bad of ["-1", "abc", "1.2345", "", "1e3", null, undefined]) expect(parseMilli(bad)).toBeNull();
  });
  it("handoverError: بالترتيب، والتجاوز، والقفل بالإقفال", () => {
    const ok = { status: "done", shiftClosureId: null, goodQty: "10.000", handedMilli: 4000, qty: "6" };
    expect(handoverError(ok)).toBeNull();
    expect(handoverError({ ...ok, status: "running" })?.code).toBe("CARD_NOT_DONE");
    expect(handoverError({ ...ok, shiftClosureId: 3 })?.code).toBe("CARD_CLOSED");
    expect(handoverError({ ...ok, qty: "0" })?.code).toBe("QTY_INVALID");
    expect(handoverError({ ...ok, qty: "6.001" })?.code).toBe("HANDOVER_EXCEEDS");
    expect(handoverError({ ...ok, handedMilli: 10000 })?.code).toBe("NOTHING_TO_HAND");
    expect(handoverError({ ...ok, goodQty: "0.000", handedMilli: 0 })?.code).toBe("NOTHING_TO_HAND");
  });
  it("المخزن: تحت التشغيل أو تام ومفعّل بس", () => {
    expect(handoverWarehouseError(null)?.code).toBe("WAREHOUSE_NOT_FOUND");
    expect(handoverWarehouseError({ active: false, kind: "wip" })?.code).toBe("WAREHOUSE_INACTIVE");
    expect(handoverWarehouseError({ active: true, kind: "raw" })?.code).toBe("WAREHOUSE_KIND_INVALID");
    expect(handoverWarehouseError({ active: true, kind: "wip" })).toBeNull();
    expect(handoverWarehouseError({ active: true, kind: "finished" })).toBeNull();
  });
  it("closureGate: شغّال ثم فاضي ثم غير مسلّم، والصفر سليم مايحتاجش تسليم", () => {
    expect(closureGate({ running: 1, cards: [card()] })?.code).toBe("CARDS_RUNNING");
    expect(closureGate({ running: 0, cards: [] })?.code).toBe("NOTHING_TO_CLOSE");
    const g = closureGate({ running: 0, cards: [card({ handedMilli: 9999 }), card({ id: 2, cardNumber: "JC-000002", goodQty: "0.000" })] });
    expect(g?.code).toBe("OUTPUT_NOT_HANDED");
    expect(g?.unhanded).toEqual([{ id: 1, cardNumber: "JC-000001", remaining: "0.001" }]);
    expect(closureGate({ running: 0, cards: [card({ handedMilli: 10000 }), card({ id: 2, goodQty: "0.000" })] })).toBeNull();
  });
  it("المجاميع: عدد وسليم وهالك وإعادة ودقايق توقف", () => {
    expect(closureTotals([card(), card({ id: 2, goodQty: "2.500", scrapQty: "0.250", reworkQty: "1.000", stoppageMinutes: 7 })])).toEqual({ cardsCount: 2, goodQty: "12.500", scrapQty: "1.250", reworkQty: "1.000", stoppageMinutes: 12 });
    expect(unhandedCards([card({ handedMilli: 10000 })])).toEqual([]);
  });
});
