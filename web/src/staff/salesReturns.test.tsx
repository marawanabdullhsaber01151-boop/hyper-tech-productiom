import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../design/components";
import { SalesReturns } from "./SalesReturns";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const ROW = (o: Record<string, unknown> = {}) => ({ id: 7, number: "RET-000007", status: "requested", reason: "عيب تصنيع", orderId: 3, orderNumber: "SO-3", invoiceNumber: "INV-3", customerName: "شركة النور", warehouseId: null, warehouseName: null, creditTotal: "0.00", decisionNote: null, creditNoteNumber: null, creditNoteId: null, requestedBy: 2, requestedAt: "2026-11-28T10:00:00Z", receivedAt: null, inspectedAt: null, decidedAt: null, lines: 1, ...o });
const LINE = (o: Record<string, unknown> = {}) => ({ id: 70, orderItemId: 1, itemId: 1, description: "كرسي", qtyRequested: "3.000", qtyReceived: null, qtyGood: null, qtyScrap: null, unitPrice: "100.00", unitCost: null, creditAmount: null, note: null, ...o });
const WHS = { items: [{ id: 9, code: "WH-F", name: "مخزن التام", kind: "finished", isDefault: true, active: true, notes: null, itemsCount: 1, keepers: [] }] };
type Call = { url: string; method: string; body: unknown };
let calls: Call[] = [];
function stub(o: { flags?: Record<string, boolean>; row?: Record<string, unknown>; lines?: unknown[] } = {}) {
  calls = [];
  const flags = { canRequest: false, canWarehouse: true, canDecide: false, ...(o.flags ?? {}) };
  sessionStorage.setItem("hyper_erp_session", JSON.stringify({ token: "t", user: { id: 1, username: "u", fullName: "م", role: "warehouse_manager" } }));
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const key = `${method} ${url.split("?")[0]!.replace("/api/v1", "")}`;
    if (key === "GET /sales-returns") return json({ data: { items: [ROW(o.row)], ...flags } });
    if (key === "GET /sales-returns/7") return json({ data: { ...ROW(o.row), lines: o.lines ?? [LINE()] } });
    if (key === "GET /warehouses") return json({ data: WHS });
    if (key === "GET /sales-returns/order/3") return json({ data: { order: { id: 3, orderNumber: "SO-3", status: "shipped", invoiceNumber: "INV-3" }, items: [{ id: 1, description: "كرسي", qty: "10.000", unitPrice: "100.00", returnable: "4.000" }] } });
    if (method === "POST") return json({ data: { id: 7, number: "RET-000007" } }, 201);
    return json({ data: {} });
  }));
}
const mount = () => render(<ToastProvider><SalesReturns /></ToastProvider>);
const openFirst = async () => {
  await screen.findAllByRole("tab", { name: "الكل" });
  fireEvent.click(screen.getByRole("tab", { name: "الكل" }));
  await screen.findAllByText("RET-000007");
  fireEvent.click(screen.getAllByRole("button", { name: "فتح" })[0]!);
};
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  window.history.replaceState({}, "", "/");
});

describe("شاشة مرتجعات المبيعات", () => {
  it("المخزن يشوف المطلوب استلامه في «مستنية إجرائي»، وزرار الطلب مش ظاهر له", async () => {
    stub();
    mount();
    await screen.findAllByText("RET-000007");
    expect(screen.getByRole("tab", { name: /مستنية إجرائي \(١|مستنية إجرائي \(1/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "مرتجع جديد" })).toBeNull();
  });
  it("الاستلام: لازم مخزن، وبعدين بيبعت المخزن والكميات", async () => {
    stub();
    mount();
    await openFirst();
    const go = await screen.findByRole("button", { name: "أكّد الاستلام" });
    fireEvent.click(go);
    expect(await screen.findAllByText("اختار مخزن الاستلام")).toBeTruthy();
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "9" } });
    fireEvent.click(screen.getByRole("button", { name: "أكّد الاستلام" }));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/sales-returns/7/receive"))).toBe(true));
    const post = calls.find((c) => c.url.endsWith("/receive"))!;
    expect(post.body).toEqual({ warehouseId: 9, lines: [{ lineId: 70, qtyReceived: "3" }] });
  });
  it("الفحص: لو الصالح + التالف مش بيساووا المستلم مفيش إرسال", async () => {
    stub({ row: { status: "received", warehouseId: 9, warehouseName: "مخزن التام" }, lines: [LINE({ qtyReceived: "3.000" })] });
    mount();
    await openFirst();
    const scrap = (await screen.findAllByRole("spinbutton"))[1]!;
    fireEvent.input(scrap, { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: "سجّل نتيجة الفحص" }));
    expect(await screen.findAllByText("الصالح + التالف لازم يساووا المستلم بالظبط")).toBeTruthy();
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    fireEvent.input(screen.getAllByRole("spinbutton")[0]!, { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "سجّل نتيجة الفحص" }));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/inspect"))).toBe(true));
    expect(calls.find((c) => c.url.endsWith("/inspect"))!.body).toEqual({ lines: [{ lineId: 70, qtyGood: "2", qtyScrap: "1" }] });
  });
  it("القرار للإدارة العليا بس: المخزن مايشوفش اعتماد/رفض، والإدارة تشوفهم وبيتطلب سبب للرفض", async () => {
    stub({ row: { status: "inspected", creditTotal: "300.00" }, lines: [LINE({ qtyReceived: "3.000", qtyGood: "3.000", qtyScrap: "0.000", creditAmount: "300.00" })] });
    mount();
    await openFirst();
    await screen.findByText("مرتجع RET-000007");
    expect(screen.queryByRole("button", { name: "اعتمد وأصدر إشعار الدائن" })).toBeNull();
    cleanup();
    stub({ flags: { canWarehouse: false, canDecide: true }, row: { status: "inspected", creditTotal: "300.00" }, lines: [LINE({ qtyReceived: "3.000", qtyGood: "3.000", qtyScrap: "0.000", creditAmount: "300.00" })] });
    mount();
    await openFirst();
    fireEvent.click(await screen.findByRole("button", { name: "ارفض المرتجع" }));
    fireEvent.click(screen.getByRole("button", { name: "تأكيد الرفض" }));
    expect(await screen.findAllByText("اكتب السبب (3 حروف على الأقل)")).toBeTruthy();
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });
  it("طلب جديد من رابط الأمر: بيحمّل البنود ويمنع كمية أكبر من المتاح", async () => {
    window.history.replaceState({}, "", "/v2/staff/sales-returns?order=3");
    stub({ flags: { canRequest: true, canWarehouse: false } });
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "اعرض بنود الأمر" }));
    await screen.findByText("كرسي");
    const qty = screen.getAllByRole("spinbutton")[1]!;
    fireEvent.input(qty, { target: { value: "5" } });
    fireEvent.input(screen.getByRole("textbox"), { target: { value: "عيب تصنيع" } });
    fireEvent.click(screen.getByRole("button", { name: "ابعت طلب المرتجع" }));
    expect(await screen.findAllByText("كمية أكبر من المتاح للإرجاع")).toBeTruthy();
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    fireEvent.input(qty, { target: { value: "4" } });
    fireEvent.click(screen.getByRole("button", { name: "ابعت طلب المرتجع" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/sales-returns"))).toBe(true));
    expect(calls.find((c) => c.method === "POST")!.body).toEqual({ orderId: 3, reason: "عيب تصنيع", lines: [{ orderItemId: 1, qty: "4" }] });
  });
});
