import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../design/components";
import { Production } from "./Production";
import { InternalOrderDialog } from "./ProductionInternalOrder";
import { canCreateInternalOrder, canCreateOrder, internalOrderError } from "./orderRules";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const ORDERS = [
  { id: 1, orderNumber: "PO-1", productName: "خليط وسيط", qty: "10", unit: "كجم", priority: "normal", workflowStatus: "completed", neededBy: "2099-01-01", createdById: 9, createdByName: "م", orderKind: "internal_wip", customerName: "إنتاج داخلي (تحت التشغيل)" },
  { id: 2, orderNumber: "PO-2", productName: "كيس", qty: "5", unit: "قطعة", priority: "normal", workflowStatus: "in_production", neededBy: "2099-01-01", createdById: 9, createdByName: "م", orderKind: "customer", customerName: "شركة" },
];
let calls: Array<{ key: string; url: string; body: unknown }> = [];
function stub() {
  calls = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const key = `${init?.method ?? "GET"} ${url.split("?")[0]!.replace("/api/v1", "")}`;
    calls.push({ key, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (key === "GET /production-workflow") return json({ data: ORDERS, stats: {} });
    if (key === "GET /production-workflow/recipes") return json({ data: [{ id: 7, productName: "خليط وسيط", productCode: "W7" }] });
    if (key === "POST /production-workflow/internal") return json({ data: { id: 9 } }, 201);
    if (key === "GET /production-workflow/team-options") return json({ supervisors: [], qualityControllers: [] });
    if (key === "GET /production-oversight/stalled") return json({ data: [] });
    return json({ data: {} });
  }));
}
function login(role: string) {
  sessionStorage.clear();
  sessionStorage.setItem("hyper_erp_session", JSON.stringify({ token: "t", user: { id: 1, username: "u", fullName: "مستخدم", role } }));
}
beforeEach(() => { history.replaceState(null, "", "/v2/staff/production?tab=orders"); localStorage.clear(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("قواعد الأمر الداخلي", () => {
  it("أدوار الإنشاء: التشغيل والإنتاج والإدارة، والموارد البشرية لأ (وأمر العميل العكس)", () => {
    for (const r of ["operations_manager", "production_manager", "executive_manager", "chairman"]) expect(canCreateInternalOrder(r)).toBe(true);
    expect(canCreateInternalOrder("hr")).toBe(false);
    expect(canCreateOrder("operations_manager")).toBe(false);
  });
  it("التحقق: منتج وكمية وتاريخ، من غير عميل", () => {
    const today = "2026-12-06";
    expect(internalOrderError({ recipeId: "", qty: "1", neededBy: "2026-12-07" }, today)).toBe("recipe");
    expect(internalOrderError({ recipeId: "1", qty: "0", neededBy: "2026-12-07" }, today)).toBe("qty");
    expect(internalOrderError({ recipeId: "1", qty: "1", neededBy: "" }, today)).toBe("date");
    expect(internalOrderError({ recipeId: "1", qty: "1", neededBy: "2026-12-05" }, today)).toBe("datePast");
    expect(internalOrderError({ recipeId: "1", qty: "2.5", neededBy: "2026-12-06" }, today)).toBeNull();
  });
});

describe("شاشة الأمر الداخلي لمنتج وسيط", () => {
  it("بتحمّل وصفات الوسيط بس وبتبعت الأمر من غير بيانات عميل", async () => {
    login("operations_manager");
    stub();
    const onDone = vi.fn();
    render(<ToastProvider><InternalOrderDialog onClose={() => undefined} onDone={onDone} /></ToastProvider>);
    await waitFor(() => expect(calls.some((c) => c.key === "GET /production-workflow/recipes" && c.url.includes("kind=wip"))).toBe(true));
    const save = screen.getByRole("button", { name: "إنشاء الأمر الداخلي" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await screen.findByRole("option", { name: /خليط وسيط/ });
    fireEvent.change(screen.getByLabelText(/المنتج الوسيط/), { target: { value: "7" } });
    fireEvent.input(screen.getByLabelText(/الكمية/), { target: { value: "12" } });
    fireEvent.input(screen.getByLabelText(/التاريخ المطلوب/), { target: { value: "2099-01-01" } });
    await waitFor(() => expect((screen.getByRole("button", { name: "إنشاء الأمر الداخلي" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "إنشاء الأمر الداخلي" }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    const post = calls.find((c) => c.key === "POST /production-workflow/internal")!;
    expect(post.body).toMatchObject({ bomRecipeId: 7, qty: "12", neededBy: "2099-01-01" });
    expect(JSON.stringify(post.body)).not.toContain("customer");
  });
});

describe("تبويبات الإنتاج: مسار العميل ومسار الوسيط منفصلين", () => {
  it("تبويب إنتاج الوسيط: زرار الأمر الداخلي وأوامر الوسيط بس", async () => {
    history.replaceState(null, "", "/v2/staff/production?tab=wip");
    login("operations_manager");
    stub();
    render(<ToastProvider><Production /></ToastProvider>);
    expect(await screen.findByRole("button", { name: "أمر إنتاج منتج وسيط" })).toBeTruthy();
    await screen.findAllByText("PO-1");
    expect(screen.queryByText("PO-2")).toBeNull();
    expect(screen.getAllByText("داخلي (وسيط)").length).toBe(1);
  });
  it("تبويب أوامر الإنتاج: أوامر العملاء بس ومفيش زرار أمر داخلي", async () => {
    login("operations_manager");
    stub();
    render(<ToastProvider><Production /></ToastProvider>);
    await screen.findAllByText("PO-2");
    expect(screen.queryByText("PO-1")).toBeNull();
    expect(screen.queryByRole("button", { name: "أمر إنتاج منتج وسيط" })).toBeNull();
  });
  it("الموارد البشرية مايشوفش زرار الأمر الداخلي", async () => {
    history.replaceState(null, "", "/v2/staff/production?tab=wip");
    login("hr");
    stub();
    render(<ToastProvider><Production /></ToastProvider>);
    await screen.findAllByText("PO-1");
    expect(screen.queryByRole("button", { name: "أمر إنتاج منتج وسيط" })).toBeNull();
  });
});
