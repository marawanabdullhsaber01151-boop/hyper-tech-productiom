import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProductionWipItems } from "./ProductionWipItems";
import { filterWipItems, wipStats, type WipItem } from "./wipItemsCore";

const item = (o: Partial<WipItem> = {}): WipItem => ({
  id: 1, code: "WIP-0001", name: "عجينة أساس", baseUnit: "kg", active: true, minStock: "0", inventoryItemId: 5, qty: "12.5", recipes: 1, usedIn: 2,
  noRecipe: false, unused: false, belowMin: false, ...o,
});
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
let data: { items: WipItem[]; nextCode: string };
beforeEach(() => {
  sessionStorage.clear();
  sessionStorage.setItem("hyper_erp_session", JSON.stringify({ token: "t", user: { id: 1, username: "u", role: "production_manager" } }));
  vi.stubGlobal("fetch", vi.fn(async () => json({ data })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("منطق بيانات الوسيط", () => {
  it("البحث بالكود أو الاسم", () => {
    const rows = [item(), item({ id: 2, code: "WIP-0002", name: "صلصة" })];
    expect(filterWipItems(rows, "صلص").map((r) => r.id)).toEqual([2]);
    expect(filterWipItems(rows, "wip-0001").map((r) => r.id)).toEqual([1]);
    expect(filterWipItems(rows, "  ").length).toBe(2);
  });
  it("المؤشرات: الموقوف ما بيتعدّش", () => {
    const rows = [item(), item({ id: 2, noRecipe: true }), item({ id: 3, belowMin: true, unused: true }), item({ id: 4, active: false })];
    expect(wipStats(rows)).toEqual({ total: 3, noRecipe: 1, belowMin: 1, unused: 1 });
  });
});

describe("تبويب بيانات الوسيط", () => {
  it("بيعرض الرصيد والاستخدام والتنبيهات والكود التالي", async () => {
    data = { items: [item(), item({ id: 2, code: "WIP-0002", name: "صلصة", inventoryItemId: null, qty: "0", recipes: 0, usedIn: 0, noRecipe: true, unused: true })], nextCode: "WIP-0003" };
    render(<ProductionWipItems />);
    expect(await screen.findByText("عجينة أساس")).toBeTruthy();
    expect(screen.getByText(/12.5 kg|١٢٫٥ kg/)).toBeTruthy();
    expect(screen.getAllByText("من غير وصفة").length).toBe(2);
    expect(screen.getByText(/WIP-0003/)).toBeTruthy();
    fireEvent.input(screen.getByLabelText("ابحث بالكود أو الاسم"), { target: { value: "صلصة" } });
    await waitFor(() => expect(screen.queryByText("عجينة أساس")).toBeNull());
  });
  it("فاضي = رسالة", async () => {
    data = { items: [], nextCode: "WIP-0001" };
    render(<ProductionWipItems />);
    expect(await screen.findByText(/مفيش منتجات وسيطة/)).toBeTruthy();
  });
});
