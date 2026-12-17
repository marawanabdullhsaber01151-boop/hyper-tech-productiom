// lesson:L10 — شجرة المواد في شاشة الوصفة: بتنزل لحد الخامة، والتكلفة لأدوار الأسعار بس
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../design/components";
import { RecipeTree } from "./RecipeTree";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const node = (name: string, kind: string, depth: number, qty: number, cost: number, children: unknown[] = [], extra: object = {}) => ({ recipeId: null, lineId: depth * 10 + qty, name, kind, unit: "kg", depth, qty, netQty: qty, scrapPct: 0, unitCostPiasters: 0, costPiasters: cost, children, ...extra });
const EXPL = (costVisible: boolean, issues: unknown[] = []) => ({
  recipeId: 1, qty: 10, lengthM: null, costVisible,
  root: node("مشترك", "product", 0, 10, 226000, [
    node("بدن", "raw", 1, 10, 15000),
    node("سلك", "wip", 1, 10, 210000, [node("نحاس", "raw", 2, 5, 200000), node("عزل", "raw", 2, 2, 10000)], { recipeId: 2 }),
  ], { unitCostPiasters: 22600 }),
  rawTotals: [{ inventoryItemId: 1, name: "نحاس", unit: "kg", qty: 5, costPiasters: 200000 }],
  totalCostPiasters: 226000, nodeCount: 5, issues,
});
let calls: string[] = [];
function stub(body: unknown, parents: Array<{ id: number; name: string }> = []) {
  calls = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input).replace("/api/v1", "");
    calls.push(url);
    return json(url.includes("/where-used") ? { recipeId: 1, parents } : body);
  }));
}
const mount = () => render(<ToastProvider><RecipeTree recipeId={1} /></ToastProvider>);
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("شجرة المواد", () => {
  it("بتتحمّل أوتوماتيك وبتعرض الوسيط وتحته الخامات، والتكلفة بالجنيه", async () => {
    stub(EXPL(true));
    mount();
    expect(await screen.findByText("سلك")).toBeTruthy();
    expect(screen.getAllByText("نحاس").length).toBeGreaterThan(0);
    expect(screen.getByText("وسيط")).toBeTruthy();
    expect(screen.getByText("إجمالي التكلفة")).toBeTruthy();
    expect(calls).toContain("/bom/1/explosion");
  });
  it("دور من غير أسعار: مفيش تكلفة وفيه تنبيه", async () => {
    stub(EXPL(false));
    mount();
    await screen.findByText("سلك");
    expect(screen.queryByText("إجمالي التكلفة")).toBeNull();
    expect(screen.getByText("التكلفة ظاهرة لأدوار الأسعار بس.")).toBeTruthy();
  });
  it("الكمية والطول بيتبعتوا في الرابط، والغلط بيمنع الزرار", async () => {
    stub(EXPL(true));
    mount();
    await screen.findByText("سلك");
    const [qty, len] = screen.getAllByRole("textbox") as HTMLInputElement[];
    fireEvent.input(qty!, { target: { value: "٢٥" } });
    fireEvent.input(len!, { target: { value: "1.5" } });
    fireEvent.click(await screen.findByRole("button", { name: /احسب الشجرة/ }));
    await waitFor(() => expect(calls.at(-1)).toBe("/bom/1/explosion?qty=25&length=1.5"));
    fireEvent.input(qty!, { target: { value: "0" } });
    // أثناء التحميل اسم الزرار بيبقى «ثواني...احسب الشجرة»؛ فنطابق بالجزء الثابت وننتظر الزرار
    const btn = (await screen.findByRole("button", { name: /احسب الشجرة/ })) as HTMLButtonElement;
    await waitFor(() => expect(btn.disabled).toBe(true));
  });
  it("المشاكل بتظهر بنص واضح (دورة، وسيط من غير وصفة)", async () => {
    stub(EXPL(true, [{ code: "CYCLE", recipeId: 1, lineId: 1, name: "سلك" }, { code: "WIP_NO_RECIPE", recipeId: 1, lineId: 2, name: "غلاف" }]));
    mount();
    expect(await screen.findByText(/«سلك» بيدخل في نفسه/)).toBeTruthy();
    expect(screen.getByText(/«غلاف» وسيط مالوش وصفة/)).toBeTruthy();
  });
  it("بيعرض الوصفات اللي بيدخل فيها المنتج الوسيط", async () => {
    stub(EXPL(true), [{ id: 4, name: "مشترك 4 فيش" }, { id: 5, name: "مشترك 6 فيش" }]);
    mount();
    expect(await screen.findByText(/بيدخل في:.*مشترك 4 فيش.*مشترك 6 فيش/)).toBeTruthy();
  });
  it("رد غير متوقع مايكسرش الشاشة", async () => {
    stub({});
    mount();
    expect(await screen.findByRole("button", { name: "احسب الشجرة" })).toBeTruthy();
    expect(screen.queryByText("إجمالي الخامات الخام")).toBeNull();
  });
});
