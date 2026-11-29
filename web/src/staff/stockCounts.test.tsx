import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../design/components";
import { StockCounts } from "./StockCounts";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const ROW = { id: 5, number: "CNT-00005", status: "submitted", abcClass: "A", notes: null, totalDiffValue: "250.00", approvalLevel: "manager", decisionNote: null, createdAt: "2026-11-28T10:00:00Z", submittedAt: "2026-11-28T11:00:00Z", decidedAt: null, warehouseId: 1, warehouseName: "مخزن الخامات", warehouseKind: "raw", lines: 2, awaitingMe: true };
const LINES = [
  { id: 50, itemId: 1, itemName: "حبيبات", unit: "كجم", abcClass: "A", systemQty: "10.000", countedQty: null, unitCost: "25.0000", diffReason: null },
  { id: 51, itemId: 2, itemName: "ألوان", unit: "كجم", abcClass: "A", systemQty: "4.000", countedQty: null, unitCost: "10.0000", diffReason: null },
];
const DETAIL = (over: Record<string, unknown> = {}) => ({ ...ROW, canSeeValue: true, threshold: 5000, lines: LINES, canCount: false, canDecide: false, canCancel: false, ...over });
const WHS = { items: [{ id: 1, code: "WH-RAW", name: "مخزن الخامات", kind: "raw", isDefault: true, active: true, notes: null, itemsCount: 2, keepers: [] }] };
type Call = { url: string; method: string; body: unknown };
let calls: Call[] = [];
function stub(opts: { canSeeValue?: boolean; detail?: unknown } = {}) {
  calls = [];
  sessionStorage.setItem("hyper_erp_session", JSON.stringify({ token: "t", user: { id: 1, username: "u", fullName: "م", role: "warehouse_manager" } }));
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const key = `${method} ${url.split("?")[0]!.replace("/api/v1", "")}`;
    if (key === "GET /stock-counts") return json({ data: { canAct: true, canSeeValue: opts.canSeeValue ?? true, items: [ROW] } });
    if (key === "GET /stock-counts/5") return json({ data: opts.detail ?? DETAIL() });
    if (key === "GET /stock-counts/abc") return json({ data: { A: 1, B: 2, C: 3, total: 6 } });
    if (key === "GET /warehouses") return json({ data: WHS });
    if (method === "POST" || method === "PATCH") return json({ data: { id: 5, number: "CNT-00005", status: "submitted" } }, method === "POST" ? 201 : 200);
    return json({ data: {} });
  }));
}
const mount = () => render(<ToastProvider><StockCounts /></ToastProvider>);
const openFirst = async () => {
  await screen.findAllByText("CNT-00005");
  fireEvent.click(screen.getAllByRole("button", { name: "فتح" })[0]!);
};
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe("شاشة الجرد والتسويات", () => {
  it("بتعرض الجرد المستني اعتمادي، وعمود قيمة الفرق، وزرار جرد جديد", async () => {
    stub();
    mount();
    expect((await screen.findAllByText("CNT-00005")).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /جرد جديد/ })).toBeTruthy();
    expect(screen.getAllByText("قيمة الفرق").length).toBeGreaterThan(0);
  });

  it("من غير صلاحية رؤية القيم (أمين المخزن): مفيش عمود قيمة، والتفاصيل بتقول إن القيمة للإدارة", async () => {
    stub({ canSeeValue: false, detail: DETAIL({ canSeeValue: false, threshold: null, totalDiffValue: null, lines: LINES.map((l) => ({ ...l, unitCost: null })) }) });
    mount();
    await screen.findAllByText("CNT-00005");
    expect(screen.queryByText("قيمة الفرق")).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: "فتح" })[0]!);
    expect(await screen.findByText(/قيمة الفرق ظاهرة لمدير المخازن والإدارة بس/)).toBeTruthy();
  });

  it("العدّ: التسليم من غير عدّ كل الأصناف مرفوض، وفرق من غير سبب مرفوض، والسليم بيتبعت", async () => {
    stub({ detail: DETAIL({ status: "open", canCount: true, canDecide: false, approvalLevel: null }) });
    mount();
    await openFirst();
    const counted = (await screen.findAllByLabelText(/المعدود/)) as HTMLInputElement[];
    fireEvent.click(screen.getByRole("button", { name: "سلّم الجرد" }));
    await screen.findAllByText(/لسه ماتعدّتش/);
    expect(calls.some((c) => c.url.endsWith("/submit"))).toBe(false);
    fireEvent.input(counted[0]!, { target: { value: "9" } });
    fireEvent.input(counted[1]!, { target: { value: "4" } });
    fireEvent.click(screen.getByRole("button", { name: "سلّم الجرد" }));
    await screen.findAllByText(/اكتب سبب الفرق/);
    expect(calls.some((c) => c.url.endsWith("/submit"))).toBe(false);
    fireEvent.input(screen.getByLabelText(/سبب الفرق/), { target: { value: "تالف" } });
    fireEvent.click(screen.getByRole("button", { name: "سلّم الجرد" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/stock-counts/5/submit"))).toBe(true));
    const body = calls.find((c) => c.url.endsWith("/submit"))!.body as { lines: Array<{ lineId: number; countedQty: string; diffReason: string }> };
    expect(body.lines).toEqual([{ lineId: 50, countedQty: "9", diffReason: "تالف" }, { lineId: 51, countedQty: "4", diffReason: "" }]);
  });

  it("حفظ العدّ بيبعت PATCH من غير تسليم", async () => {
    stub({ detail: DETAIL({ status: "open", canCount: true, approvalLevel: null }) });
    mount();
    await openFirst();
    const counted = (await screen.findAllByLabelText(/المعدود/)) as HTMLInputElement[];
    fireEvent.input(counted[0]!, { target: { value: "10" } });
    fireEvent.click(screen.getByRole("button", { name: "احفظ العدّ" }));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH" && c.url.endsWith("/stock-counts/5/lines"))).toBe(true));
    expect(calls.some((c) => c.url.endsWith("/submit"))).toBe(false);
  });

  it("الاعتماد: زرار الاعتماد بيطلب تأكيد وبعدها بيبعت /approve", async () => {
    stub({ detail: DETAIL({ canDecide: true, countedQtyFilled: true, lines: LINES.map((l, i) => ({ ...l, countedQty: i === 0 ? "9.000" : "4.000", diffReason: i === 0 ? "تالف" : null })) }) });
    mount();
    await openFirst();
    fireEvent.click(await screen.findByRole("button", { name: "اعتمد التسوية" }));
    expect(calls.some((c) => c.url.endsWith("/approve"))).toBe(false);
    fireEvent.click(await screen.findByRole("button", { name: "تأكيد الاعتماد" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/stock-counts/5/approve"))).toBe(true));
  });

  it("الرفض بيطلب سبب 3 حروف، وبعدها بيبعت /reject", async () => {
    stub({ detail: DETAIL({ canDecide: true }) });
    mount();
    await openFirst();
    fireEvent.click(await screen.findByRole("button", { name: "ارفض التسوية" }));
    fireEvent.click(await screen.findByRole("button", { name: "تأكيد الرفض" }));
    expect(calls.some((c) => c.url.endsWith("/reject"))).toBe(false);
    fireEvent.input(screen.getByLabelText(/^السبب/), { target: { value: "محتاج إعادة عدّ" } });
    fireEvent.click(screen.getByRole("button", { name: "تأكيد الرفض" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/stock-counts/5/reject"))).toBe(true));
    expect(calls.find((c) => c.url.endsWith("/reject"))!.body).toEqual({ reason: "محتاج إعادة عدّ" });
  });

  it("جرد جديد: لازم تختار المخزن، وبيبين أعداد ABC، وبيبعت الفئة", async () => {
    stub();
    mount();
    fireEvent.click(await screen.findByRole("button", { name: /جرد جديد/ }));
    fireEvent.click(await screen.findByRole("button", { name: "ابدأ الجرد" }));
    await screen.findAllByText(/اختار المخزن الأول/);
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    const selects = (await screen.findAllByRole("combobox")) as HTMLSelectElement[];
    await waitFor(() => expect(selects[0]!.options.length).toBeGreaterThan(1));
    fireEvent.change(selects[0]!, { target: { value: "1" } });
    expect(await screen.findByText(/A: 1/)).toBeTruthy();
    fireEvent.change(selects[1]!, { target: { value: "A" } });
    fireEvent.click(screen.getByRole("button", { name: "ابدأ الجرد" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/stock-counts"))).toBe(true));
    expect(calls.find((c) => c.method === "POST")!.body).toEqual({ warehouseId: 1, abcClass: "A", notes: null });
  });
});
