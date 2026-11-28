import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../design/components";
import { WarehouseTransfers } from "./WarehouseTransfers";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const ROW = { id: 7, number: "TRF-00007", status: "sent", hasDiff: false, notes: null, createdAt: "2026-11-28T10:00:00Z", closedAt: null, createdByName: "أمين ١", fromId: 1, fromName: "مخزن الخامات", fromKind: "raw", toId: 2, toName: "تحت التشغيل 1", toKind: "wip", lines: 1, awaitingMe: true };
const DETAIL = (over: Record<string, unknown> = {}) => ({ ...ROW, closeNote: null, canReceive: true, canCancel: false, lines: [{ id: 70, itemId: 1, itemName: "حبيبات", unit: "كجم", qtySent: "10", qtyReceived: null, diffReason: null }], ...over });
const WHS = { items: [
  { id: 1, code: "WH-RAW", name: "مخزن الخامات", kind: "raw", isDefault: true, active: true, notes: null, itemsCount: 1, keepers: [] },
  { id: 2, code: "WH-WIP", name: "تحت التشغيل 1", kind: "wip", isDefault: true, active: true, notes: null, itemsCount: 0, keepers: [] },
] };
type Call = { url: string; method: string; body: unknown };
let calls: Call[] = [];
function stub(opts: { canAct?: boolean; detail?: unknown } = {}) {
  calls = [];
  sessionStorage.setItem("hyper_erp_session", JSON.stringify({ token: "t", user: { id: 1, username: "u", fullName: "م", role: "storekeeper" } }));
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const key = `${method} ${url.split("?")[0]!.replace("/api/v1", "")}`;
    if (key === "GET /warehouse-transfers") return json({ data: { canAct: opts.canAct ?? true, items: [ROW] } });
    if (key === "GET /warehouse-transfers/7") return json({ data: opts.detail ?? DETAIL() });
    if (key === "GET /warehouses") return json({ data: WHS });
    if (key === "GET /warehouses/stock") return json({ data: { rows: [{ itemId: 1, itemName: "حبيبات", unit: "كجم", minQty: "0", qty: "100", reserved: "20", warehouseId: 1, warehouseName: "مخزن الخامات" }] } });
    if (method === "POST") return json({ data: { id: 7, number: "TRF-00007" } }, 201);
    return json({ data: {} });
  }));
}
/** الخيارات بتيجي من السيرفر بعد ما النافذة تتفتح، فلازم نستناها قبل ما نختار. */
async function pickRoute(from: string, to: string) {
  const selects = (await screen.findAllByRole("combobox")) as HTMLSelectElement[];
  await waitFor(() => expect(selects[0]!.options.length).toBeGreaterThan(1));
  fireEvent.change(selects[0]!, { target: { value: from } });
  await waitFor(() => expect(selects[1]!.options.length).toBeGreaterThan(1));
  fireEvent.change(selects[1]!, { target: { value: to } });
}
const mount = () => render(<ToastProvider><WarehouseTransfers /></ToastProvider>);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe("شاشة التحويلات بين المخازن", () => {
  it("بتعرض التحويل المستني استلامي وزرار تحويل جديد", async () => {
    stub();
    mount();
    expect((await screen.findAllByText("TRF-00007")).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /تحويل جديد/ })).toBeTruthy();
  });

  it("من غير صلاحية عمل (canAct=false) مفيش زرار تحويل جديد", async () => {
    stub({ canAct: false });
    mount();
    await screen.findAllByText("TRF-00007");
    expect(screen.queryByRole("button", { name: /تحويل جديد/ })).toBeNull();
  });

  it("الاستلام الكامل بيبعت الكميات الفعلية من غير سبب", async () => {
    stub();
    mount();
    await screen.findAllByText("TRF-00007");
    fireEvent.click(screen.getAllByRole("button", { name: "فتح" })[0]!);
    fireEvent.click(await screen.findByRole("button", { name: "أكّد الاستلام" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/warehouse-transfers/7/receive"))).toBe(true));
    const body = calls.find((c) => c.url.endsWith("/receive"))!.body as { lines: Array<{ lineId: number; qtyReceived: number; diffReason: string | null }> };
    expect(body.lines).toEqual([{ lineId: 70, qtyReceived: 10, diffReason: null }]);
  });

  it("النقص من غير سبب مابيتبعتش، ومعاه سبب بيتبعت", async () => {
    stub();
    mount();
    await screen.findAllByText("TRF-00007");
    fireEvent.click(screen.getAllByRole("button", { name: "فتح" })[0]!);
    const qty = (await screen.findAllByLabelText(/المستلَم فعلًا/))[0] as HTMLInputElement;
    fireEvent.input(qty, { target: { value: "8" } });
    fireEvent.click(screen.getByRole("button", { name: "أكّد الاستلام" }));
    await screen.findAllByText(/اكتب سبب النقص/);
    expect(calls.some((c) => c.url.endsWith("/receive"))).toBe(false);
    fireEvent.input(screen.getByLabelText(/سبب النقص/), { target: { value: "تلف في الطريق" } });
    fireEvent.click(screen.getByRole("button", { name: "أكّد الاستلام" }));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/receive"))).toBe(true));
    const body = calls.find((c) => c.url.endsWith("/receive"))!.body as { lines: Array<{ qtyReceived: number; diffReason: string }> };
    expect(body.lines[0]).toMatchObject({ qtyReceived: 8, diffReason: "تلف في الطريق" });
  });

  it("الرفض بيطلب سبب، وبعدها بيبعت /reject", async () => {
    stub();
    mount();
    await screen.findAllByText("TRF-00007");
    fireEvent.click(screen.getAllByRole("button", { name: "فتح" })[0]!);
    fireEvent.click(await screen.findByRole("button", { name: "ارفض التحويل" }));
    fireEvent.click(await screen.findByRole("button", { name: "تأكيد الرفض" }));
    expect(calls.some((c) => c.url.endsWith("/reject"))).toBe(false);
    fireEvent.input(screen.getByLabelText(/^السبب/), { target: { value: "مش طلبي" } });
    fireEvent.click(screen.getByRole("button", { name: "تأكيد الرفض" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/warehouse-transfers/7/reject"))).toBe(true));
    expect(calls.find((c) => c.url.endsWith("/reject"))!.body).toEqual({ reason: "مش طلبي" });
  });

  it("اللي سلّم التحويل (مايقدرش يستلم) بيشوف ملاحظة، وزرار الإلغاء بس لو مسموح", async () => {
    stub({ detail: DETAIL({ canReceive: false, canCancel: true }) });
    mount();
    await screen.findAllByText("TRF-00007");
    fireEvent.click(screen.getAllByRole("button", { name: "فتح" })[0]!);
    expect(await screen.findByText(/لازم أمين تاني يأكّد الاستلام/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "أكّد الاستلام" })).toBeNull();
    expect(screen.getByRole("button", { name: "الغي التحويل" })).toBeTruthy();
  });

  it("تحويل جديد: كمية أكبر من المتاح (100 − 20 محجوز) مابتتبعتش، والصح بيتبعت", async () => {
    stub();
    mount();
    await screen.findAllByText("TRF-00007");
    fireEvent.click(screen.getByRole("button", { name: /تحويل جديد/ }));
    await pickRoute("1", "2");
    await waitFor(() => expect(calls.some((c) => c.url.includes("/warehouses/stock") && c.url.includes("warehouseId=1"))).toBe(true));
    await waitFor(() => expect(screen.getAllByRole("combobox").length).toBeGreaterThan(2));
    const item = screen.getAllByRole("combobox")[2] as HTMLSelectElement;
    await waitFor(() => expect(Array.from(item.options).some((o) => o.value === "1")).toBe(true));
    fireEvent.change(item, { target: { value: "1" } });
    const qty = screen.getByLabelText(/الكمية/) as HTMLInputElement;
    fireEvent.input(qty, { target: { value: "81" } });
    fireEvent.click(screen.getByRole("button", { name: "سلّم التحويل" }));
    await screen.findAllByText(/أكبر من المتاح/);
    expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/warehouse-transfers"))).toBe(false);
    fireEvent.input(qty, { target: { value: "80" } });
    fireEvent.click(screen.getByRole("button", { name: "سلّم التحويل" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/warehouse-transfers"))).toBe(true));
    expect(calls.find((c) => c.method === "POST")!.body).toEqual({ fromWarehouseId: 1, toWarehouseId: 2, notes: null, lines: [{ itemId: 1, qty: 80 }] });
  });

  it("مسار مش مسموح (تام ← خام) بيتعرض له تنبيه ومابيتبعتش", async () => {
    stub();
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const key = `${init?.method ?? "GET"} ${String(input).split("?")[0]!.replace("/api/v1", "")}`;
      if (key === "GET /warehouse-transfers") return json({ data: { canAct: true, items: [] } });
      if (key === "GET /warehouses") return json({ data: { items: [{ ...WHS.items[0], id: 1, kind: "finished", name: "تام" }, { ...WHS.items[0], id: 2, kind: "raw", name: "خام" }] } });
      return json({ data: { rows: [] } });
    }));
    mount();
    fireEvent.click(await screen.findByRole("button", { name: /تحويل جديد/ }));
    await pickRoute("1", "2");
    fireEvent.click(screen.getByRole("button", { name: "سلّم التحويل" }));
    expect((await screen.findAllByText(/مش مسموح/)).length).toBeGreaterThan(0);
  });
});
