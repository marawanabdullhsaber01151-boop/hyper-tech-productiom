import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../design/components";
import { SupplierReturns } from "./SupplierReturns";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const ROW = (o: Record<string, unknown> = {}) => ({ id: 7, number: "RTV-000007", status: "requested", reason: "عيب جودة", poId: 3, poNumber: "PO-3", receiptId: 5, receiptNumber: "GRN-5", supplierName: "مورد الخشب", warehouseId: 2, warehouseName: "خامات 1", debitTotal: "200.00", decisionNote: null, debitNoteNumber: null, debitNoteId: null, requestedBy: 2, requestedAt: "2026-11-28T10:00:00Z", decidedAt: null, dispatchedAt: null, lines: 1, ...o });
const LINE = { id: 70, receiptLineId: 1, poItemId: 1, itemId: 1, description: "خشب", qty: "4.000", unitPrice: "50.00", amount: "200.00" };
const RECEIPTS = [{ id: 5, receiptNumber: "GRN-5", poId: 3, poNumber: "PO-3", supplierName: "مورد الخشب", status: "accepted", notes: null, receivedByName: "س", receivedAt: "2026-11-20T10:00:00Z", inspectedByName: "ج", inspectedAt: "2026-11-20T12:00:00Z", inspectionNotes: null, lines: [] }];
type Call = { url: string; method: string; body: unknown };
let calls: Call[] = [];
function stub(o: { flags?: Record<string, boolean>; row?: Record<string, unknown> } = {}) {
  calls = [];
  const flags = { canRequest: false, canDecide: false, canWarehouse: true, ...(o.flags ?? {}) };
  sessionStorage.setItem("hyper_erp_session", JSON.stringify({ token: "t", user: { id: 1, username: "u", fullName: "م", role: "warehouse_manager" } }));
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const key = `${method} ${url.split("?")[0]!.replace("/api/v1", "")}`;
    if (key === "GET /supplier-returns") return json({ data: { items: [ROW(o.row)], ...flags } });
    if (key === "GET /supplier-returns/7") return json({ data: { ...ROW(o.row), lines: [LINE] } });
    if (key === "GET /purchases/receipts") return json({ data: RECEIPTS });
    if (key === "GET /supplier-returns/receipt/5") return json({ data: { receipt: { id: 5, receiptNumber: "GRN-5", status: "accepted", poId: 3, poNumber: "PO-3", poStatus: "received", supplierName: "مورد الخشب" }, lines: [{ id: 1, description: "خشب", unit: "م", accepted: "10.000", unitPrice: "50.00", committed: "6.000", returnable: "4.000" }] } });
    if (method === "POST") return json({ data: { id: 7, number: "RTV-000007" } }, 201);
    return json({ data: {} });
  }));
}
const mount = () => render(<ToastProvider><SupplierReturns /></ToastProvider>);
const openFirst = async () => {
  await screen.findAllByRole("tab", { name: "الكل" });
  fireEvent.click(screen.getByRole("tab", { name: "الكل" }));
  await screen.findAllByText("RTV-000007");
  fireEvent.click(screen.getAllByRole("button", { name: "فتح" })[0]!);
};
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  window.history.replaceState({}, "", "/");
});

describe("شاشة مرتجعات الموردين", () => {
  it("المخزن مايشوفش زرار الطلب، ولا اعتماد/رفض على مرتجع مطلوب", async () => {
    stub();
    mount();
    await openFirst();
    await screen.findByText("مرتجع RTV-000007");
    expect(screen.queryByRole("button", { name: "مرتجع جديد" })).toBeNull();
    expect(screen.queryByRole("button", { name: "اعتمد المرتجع" })).toBeNull();
    expect(screen.queryByRole("button", { name: "اصرف للمورد وأصدر إشعار المدين" })).toBeNull();
  });
  it("المخزن يصرف المرتجع المعتمد، والطلب بيروح لـ /dispatch", async () => {
    stub({ row: { status: "approved" } });
    mount();
    await openFirst();
    fireEvent.click(await screen.findByRole("button", { name: "اصرف للمورد وأصدر إشعار المدين" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/supplier-returns/7/dispatch"))).toBe(true));
  });
  it("المعتمد يشوف اعتماد/رفض، والرفض بيتطلب سبب قبل الإرسال", async () => {
    stub({ flags: { canWarehouse: false, canDecide: true } });
    mount();
    await openFirst();
    fireEvent.click(await screen.findByRole("button", { name: "ارفض المرتجع" }));
    fireEvent.click(screen.getByRole("button", { name: "تأكيد الرفض" }));
    expect(await screen.findAllByText("اكتب السبب (3 حروف على الأقل)")).toBeTruthy();
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    fireEvent.input(screen.getByRole("textbox"), { target: { value: "السعر غلط" } });
    fireEvent.click(screen.getByRole("button", { name: "تأكيد الرفض" }));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/reject"))).toBe(true));
    expect(calls.find((c) => c.url.endsWith("/reject"))!.body).toEqual({ reason: "السعر غلط" });
  });
  it("المرتجع المصروف بيظهر له زرار طباعة إشعار المدين", async () => {
    stub({ row: { status: "dispatched", debitNoteNumber: "DN-000001", debitNoteId: 9 } });
    mount();
    await openFirst();
    expect(await screen.findByRole("button", { name: "اطبع إشعار المدين" })).toBeTruthy();
  });
  it("طلب جديد من رابط الإيصال: بيحمّل البنود ويمنع كمية أكبر من المتاح", async () => {
    window.history.replaceState({}, "", "/v2/staff/supplier-returns?receipt=5");
    stub({ flags: { canRequest: true, canWarehouse: false } });
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "اعرض بنود الإيصال" }));
    await screen.findByText("خشب");
    const qty = screen.getAllByRole("spinbutton")[0]!;
    fireEvent.input(qty, { target: { value: "5" } });
    fireEvent.input(screen.getByRole("textbox"), { target: { value: "عيب جودة" } });
    fireEvent.click(screen.getByRole("button", { name: "ابعت طلب المرتجع" }));
    expect(await screen.findAllByText("كمية أكبر من المتاح للإرجاع")).toBeTruthy();
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    fireEvent.input(qty, { target: { value: "4" } });
    fireEvent.click(screen.getByRole("button", { name: "ابعت طلب المرتجع" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/supplier-returns"))).toBe(true));
    expect(calls.find((c) => c.method === "POST")!.body).toEqual({ receiptId: 5, reason: "عيب جودة", lines: [{ receiptLineId: 1, qty: "4" }] });
  });
});
