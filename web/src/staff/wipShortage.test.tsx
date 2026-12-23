import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../design/components";
import { Production } from "./Production";
import { wipOrderQty, wipShortage, type CheckedMaterial } from "./materialsRules";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const ORDERS = [{ id: 5, orderNumber: "PO-5", productName: "منتج تام", qty: "10", unit: "قطعة", priority: "normal", workflowStatus: "materials_requested", neededBy: "2099-01-01", createdById: 9, lifecycleRevision: 1 }];
const mat = (o: Partial<CheckedMaterial> = {}): CheckedMaterial => ({ inventoryItemId: 2, materialName: "عجينة", requestedQty: "5.000", availableQty: "3.000", unit: "كجم", sufficient: false, wip: { recipeId: 7, recipeName: "عجينة" }, ...o });
let check: { materials: CheckedMaterial[]; allSufficient: boolean };
let calls: Array<{ key: string; body: unknown }> = [];
function stub() {
  calls = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${String(input).split("?")[0]!.replace("/api/v1", "")}`;
    calls.push({ key, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (key === "GET /production-workflow") return json({ data: ORDERS, stats: {} });
    if (key === "GET /production-workflow/5/materials-check") return json(check);
    if (key === "GET /production-workflow/recipes") return json({ data: [{ id: 7, productName: "عجينة", productCode: "WIP-0001" }] });
    if (key.endsWith("/lifecycle")) return json({ viewKind: "canonical_workflow_order", data: { blockedGates: [], conformance: { ok: true }, children: [], timeline: [] } });
    return json({ data: {} });
  }));
}
function login(role: string) {
  sessionStorage.clear();
  sessionStorage.setItem("hyper_erp_session", JSON.stringify({ token: "t", user: { id: 1, username: "u", fullName: "مستخدم", role } }));
}
beforeEach(() => { history.replaceState(null, "", "/v2/staff/production?tab=orders"); localStorage.clear(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("قواعد اقتراح إنتاج الوسيط", () => {
  it("الكمية = النقص بأقصى 3 خانات من غير أصفار زيادة", () => {
    expect(wipOrderQty(mat())).toBe("2");
    expect(wipOrderQty(mat({ requestedQty: "5.250", availableQty: "3.000" }))).toBe("2.25");
  });
  it("الاقتراح بس مع نقص وخامة وسيط", () => {
    expect(wipShortage(mat())).toEqual({ recipeId: 7, qty: "2" });
    expect(wipShortage(mat({ sufficient: true, availableQty: "9.000" }))).toBeNull();
    expect(wipShortage(mat({ wip: null }))).toBeNull();
    expect(wipShortage(mat({ wip: undefined }))).toBeNull();
    expect(wipShortage(mat({ wip: { recipeId: null, recipeName: null } }))).toEqual({ recipeId: null, qty: "2" });
  });
});

describe("«اطلب إنتاج وسيط» في قرار الخامات", () => {
  const openDecision = async () => {
    fireEvent.click(await screen.findByRole("button", { name: "قرار الخامات" }));
    return screen.findByRole("dialog");
  };
  it("مدير التشغيل: الزرار بيفتح أمر داخلي بالوصفة والنقص، ويبعته من غير عميل", async () => {
    login("operations_manager");
    check = { materials: [mat()], allSufficient: false };
    stub();
    render(<ToastProvider><Production /></ToastProvider>);
    const dlg = await openDecision();
    fireEvent.click(await within(dlg).findByRole("button", { name: "اطلب إنتاج وسيط" }));
    const form = await screen.findByRole("dialog");
    expect(await within(form).findByDisplayValue("2")).toBeTruthy();
    fireEvent.input(within(form).getByLabelText(/التاريخ المطلوب/), { target: { value: "2099-02-01" } });
    fireEvent.click(within(form).getByRole("button", { name: "إنشاء الأمر الداخلي" }));
    await waitFor(() => expect(calls.find((c) => c.key === "POST /production-workflow/internal")?.body).toMatchObject({ bomRecipeId: 7, qty: "2", forOrderId: 5, notes: "لتغطية نقص وسيط في أمر PO-5" }));
    expect(JSON.stringify(calls.find((c) => c.key === "POST /production-workflow/internal")?.body)).not.toMatch(/customer/i);
  });
  it("أمين المخزن: مفيش زرار، فيه تلميح يطلب من الإنتاج", async () => {
    login("warehouse_manager");
    check = { materials: [mat()], allSufficient: false };
    stub();
    render(<ToastProvider><Production /></ToastProvider>);
    const dlg = await openDecision();
    expect(await within(dlg).findByText(/منتج وسيط ناقص/)).toBeTruthy();
    expect(within(dlg).queryByRole("button", { name: "اطلب إنتاج وسيط" })).toBeNull();
  });
  it("وسيط من غير وصفة: رسالة، ومفيش زرار", async () => {
    login("operations_manager");
    check = { materials: [mat({ wip: { recipeId: null, recipeName: null } })], allSufficient: false };
    stub();
    render(<ToastProvider><Production /></ToastProvider>);
    const dlg = await openDecision();
    expect(await within(dlg).findByText(/مالوش وصفة فعّالة/)).toBeTruthy();
    expect(within(dlg).queryByRole("button", { name: "اطلب إنتاج وسيط" })).toBeNull();
  });
  it("أمر وسيط جاري بيغطي النقص كله: بيتعرض رقمه ومفيش زرار طلب جديد", async () => {
    login("operations_manager");
    check = { materials: [mat({ wip: { recipeId: 7, recipeName: "عجينة", openOrders: [{ id: 1, orderNumber: "WPO-0001", qty: "2", status: "claimed" }], toOrder: 0 } })], allSufficient: false };
    stub();
    render(<ToastProvider><Production /></ToastProvider>);
    const dlg = await openDecision();
    expect(await within(dlg).findByText(/أمر وسيط جاري لنفس الأمر/)).toBeTruthy();
    expect(within(dlg).getByText(/WPO-0001/)).toBeTruthy();
    expect(within(dlg).queryByRole("button", { name: "اطلب إنتاج وسيط" })).toBeNull();
  });
  it("أمر جاري بيغطي جزء: بيتعرض والزرار بيفضل للباقي بس", async () => {
    login("operations_manager");
    check = { materials: [mat({ wip: { recipeId: 7, recipeName: "عجينة", openOrders: [{ id: 1, orderNumber: "WPO-0001", qty: "1", status: "claimed" }], toOrder: 1 } })], allSufficient: false };
    stub();
    render(<ToastProvider><Production /></ToastProvider>);
    const dlg = await openDecision();
    expect(await within(dlg).findByText(/لسه ناقص 1 كجم/)).toBeTruthy();
    fireEvent.click(within(dlg).getByRole("button", { name: "اطلب إنتاج وسيط" }));
    const form = await screen.findByRole("dialog");
    expect(await within(form).findByDisplayValue("1")).toBeTruthy();
  });
  it("خامة عادية ناقصة: مفيش اقتراح", async () => {
    login("operations_manager");
    check = { materials: [mat({ wip: null })], allSufficient: false };
    stub();
    render(<ToastProvider><Production /></ToastProvider>);
    const dlg = await openDecision();
    await within(dlg).findByText(/ناقص 2 كجم/);
    expect(within(dlg).queryByRole("button", { name: "اطلب إنتاج وسيط" })).toBeNull();
  });
});

describe("ADR 0075: عرض تحويل وحدة السطر في قرار الخامات", () => {
  it("بيعرض الكمية بوحدة المخزون ومعاها كمية الوصفة، وبيحذّر لو مفيش تحويل", async () => {
    login("operations_manager");
    check = {
      materials: [
        mat({ inventoryItemId: 3, materialName: "سلك", requestedQty: "0.006", availableQty: "2.000", unit: "بكرة", sufficient: true, wip: null, lineQty: "3.000", lineUnit: "متر" }),
        mat({ inventoryItemId: 4, materialName: "غطاء", requestedQty: "9.000", availableQty: "9.000", unit: "قطعة", sufficient: false, wip: null, lineQty: "9.000", lineUnit: "كرتونة", unitUnresolved: true }),
      ],
      allSufficient: false,
    };
    stub();
    render(<ToastProvider><Production /></ToastProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "قرار الخامات" }));
    const dlg = within(await screen.findByRole("dialog"));
    expect(await dlg.findByText(/في الوصفة: 3 متر/)).toBeTruthy();
    expect(dlg.getByText(/9 كرتونة: مفيش تحويل لوحدة المخزون/)).toBeTruthy();
  });
});
