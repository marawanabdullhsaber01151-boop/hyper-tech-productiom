import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../design/components";
import { StockMovements } from "./StockMovements";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const MV = (id: number, o: Record<string, unknown> = {}) => ({
  id, createdAt: "2026-11-01T10:00:00Z", itemId: 1, itemName: "خشب", unit: "م", warehouseId: 2, warehouseName: "خامات 1", warehouseKind: "raw", movementType: "in", qty: "5.000",
  balanceBefore: 0, balanceAfter: 5, referenceType: "adjustment", referenceId: 1, notes: "جرد يدوي", reversedBy: null, reversible: true, ...o,
});
type Call = { url: string; method: string; body: unknown };
let calls: Call[] = [];
function stub(o: { access: Record<string, boolean>; warehouses?: unknown[]; pages?: Array<{ items: unknown[]; next: number | null }>; failWh?: boolean }) {
  calls = [];
  let page = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const path = url.split("?")[0]!.replace("/api/v1", "");
    if (path === "/stock-movements/access") return json({ data: o.access });
    if (path === "/warehouses") return o.failWh ? json({ error: { message: "x" } }, 403) : json({ data: { items: o.warehouses ?? [] } });
    if (method === "POST" && path.endsWith("/reverse")) return json({ data: { id: 99 } }, 201);
    if (path === "/stock-movements" || /^\/warehouses\/\d+\/movements$/.test(path)) {
      const p = o.pages?.[Math.min(page++, o.pages.length - 1)] ?? { items: [MV(7)], next: null };
      return json({ data: p });
    }
    return json({ data: {} });
  }));
}
const mount = () => render(<ToastProvider><StockMovements /></ToastProvider>);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("شاشة حركات المخزون", () => {
  it("اللي معاه كل الحركات بيشوف التجميع من /stock-movements وعمود المخزن", async () => {
    stub({ access: { viewAll: true, canView: true, canReverse: false }, warehouses: [{ id: 2, name: "خامات 1", kind: "raw" }] });
    mount();
    expect(await screen.findByText("جرد يدوي")).toBeTruthy();
    expect(calls.some((c) => c.url.includes("/api/v1/stock-movements?") || c.url.endsWith("/api/v1/stock-movements"))).toBe(true);
    expect(screen.getAllByText("خامات 1").length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "اعكس الحركة" })).toBeNull();
  });
  it("أمين المخزن بيختار مخزن من مخازنه وحركاته بتيجي من مسار المخزن، من غير تجميع", async () => {
    stub({ access: { viewAll: false, canView: true, canReverse: false }, warehouses: [{ id: 2, name: "خامات 1", kind: "raw" }, { id: 3, name: "خامات 2", kind: "raw" }] });
    mount();
    await screen.findByText("اختار مخزن من مخازنك عشان تشوف حركاته.");
    expect(calls.some((c) => /\/stock-movements(\?|$)/.test(c.url) && !c.url.includes("access"))).toBe(false);
    fireEvent.change(screen.getByRole("combobox", { name: "اختار المخزن" }), { target: { value: "3" } });
    expect(await screen.findByText("جرد يدوي")).toBeTruthy();
    expect(calls.some((c) => c.url.includes("/api/v1/warehouses/3/movements"))).toBe(true);
  });
  it("أمين من غير مخزن معيّن بيشوف رسالة تعيين، ومفيش حركات", async () => {
    stub({ access: { viewAll: false, canView: true, canReverse: false }, warehouses: [] });
    mount();
    expect((await screen.findAllByText(/لسه ماتعيّنتش على مخزن/)).length).toBeGreaterThan(0);
    expect(calls.some((c) => c.url.includes("/movements"))).toBe(false);
  });
  it("مفيش صلاحية: رسالة بس ومفيش طلب حركات", async () => {
    stub({ access: { viewAll: false, canView: false, canReverse: false } });
    mount();
    expect((await screen.findAllByText("مفيش عندك صلاحية لحركات المخزون.")).length).toBeGreaterThan(0);
    expect(calls.some((c) => c.url.includes("/movements") || /\/stock-movements(\?|$)/.test(c.url.replace("/access", "")) && !c.url.includes("access"))).toBe(false);
  });
  it("الترقيم: «حمّل حركات أقدم» بيبعت before ويضيف من غير تكرار", async () => {
    stub({ access: { viewAll: true, canView: true, canReverse: false }, pages: [{ items: [MV(9, { notes: "الأحدث" })], next: 9 }, { items: [MV(8, { notes: "الأقدم" })], next: null }] });
    mount();
    await screen.findByText("الأحدث");
    fireEvent.click(screen.getByRole("button", { name: "حمّل حركات أقدم" }));
    expect(await screen.findByText("الأقدم")).toBeTruthy();
    expect(calls.some((c) => c.url.includes("before=9"))).toBe(true);
    expect(screen.getByText("الأحدث")).toBeTruthy();
  });
  it("العكس: لازم سبب، وبيروح لـ /reverse بالسبب، والحركة المتعكسة بتظهر «اتعكست» من غير زرار", async () => {
    stub({ access: { viewAll: true, canView: true, canReverse: true }, pages: [{ items: [MV(7), MV(6, { reversedBy: 8, notes: "اتعكست قبل" })], next: null }] });
    mount();
    await screen.findByText("جرد يدوي");
    expect(screen.getAllByText("اتعكست").length).toBe(1);
    expect(screen.getAllByRole("button", { name: "اعكس الحركة" }).length).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "اعكس الحركة" }));
    fireEvent.click(await screen.findByRole("button", { name: "اعكس" }));
    expect((await screen.findAllByText("اكتب السبب (3 حروف على الأقل)")).length).toBeGreaterThan(0);
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    fireEvent.input(screen.getByRole("textbox"), { target: { value: "عدّ غلط" } });
    fireEvent.click(screen.getByRole("button", { name: "اعكس" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/stock-movements/7/reverse"))).toBe(true));
    expect(calls.find((c) => c.method === "POST")!.body).toEqual({ reason: "عدّ غلط" });
  });
});
