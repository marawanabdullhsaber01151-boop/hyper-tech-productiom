import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../design/components";
import { Foundation } from "./Foundation";
import { canDeleteConversion, conversionIssuesOf, hasConversionErrors, isConversionUsed } from "./itemsCore";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const ITEM = { id: 7, code: "RM-1", name: "رصاص", itemType: "raw_material", baseUnit: "kg", active: true, lotTracked: false, serialTracked: false, shelfLifeDays: null, minStock: "0.000", notes: null, status: "active", version: 1, pendingChangePayload: null, pendingChangeReason: null, pendingChangeRequestedByName: null, pendingChangeRequestedAt: null };
const CONVS = [
  { id: 1, fromUnit: "كرتونة", toUnit: "kg", factor: "12", active: true, usage: { recipeLines: 0, portalRecipes: 0 } },
  { id: 2, fromUnit: "شكارة", toUnit: "kg", factor: "25", active: true, usage: { recipeLines: 3, portalRecipes: 0 } },
  { id: 3, fromUnit: "علبة", toUnit: "kg", factor: "2", active: false, usage: { recipeLines: 0, portalRecipes: 0 } },
];
let calls: Array<{ key: string; body: unknown }> = [];
let postReply: () => Response;

function stub() {
  calls = [];
  postReply = () => json({ id: 9 }, 201);
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${String(input).split("?")[0]!.replace("/api/v1", "")}`;
    calls.push({ key, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (key === "GET /foundation/items") return json([ITEM]);
    if (key === "GET /foundation/items/7/conversions") return json(CONVS);
    if (key === "POST /foundation/items/7/conversions") return postReply();
    if (key === "DELETE /foundation/items/7/conversions/1") return json({ deleted: CONVS[0] });
    if (key.startsWith("GET /foundation/")) return json([]);
    return json({});
  }));
}
function login() {
  sessionStorage.clear();
  sessionStorage.setItem("hyper_erp_session", JSON.stringify({ token: "t", user: { id: 1, username: "u", fullName: "مستخدم", role: "chairman" } }));
}
async function openDialog() {
  login();
  stub();
  history.replaceState(null, "", "/v2/staff/foundation");
  render(<ToastProvider><Foundation /></ToastProvider>);
  fireEvent.click(await screen.findByRole("tab", { name: "الأصناف" }));
  await screen.findByText("رصاص");
  fireEvent.click(screen.getByRole("button", { name: "تحويلات الوحدات" }));
  const dialog = within(await screen.findByRole("dialog"));
  await dialog.findByText(/1 كرتونة = 12 kg/);
  return dialog;
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("تحويلات الوحدات: مرونة المسح والتعديل والإيقاف", () => {
  it("بيعرض الموقوف بعلامته، والمستخدم من غير زر مسح وبملاحظة إيقاف", async () => {
    const dialog = await openDialog();
    expect(dialog.getByText("موقوف")).toBeTruthy();
    expect(dialog.getByText(/مستخدم في 3 سطر وصفة/)).toBeTruthy();
    expect(dialog.getByText("مستخدم في وصفات — اعمله إيقاف")).toBeTruthy();
    expect(dialog.getAllByRole("button", { name: "مسح" })).toHaveLength(2); // الكرتونة والعلبة بس
  });

  it("مسح تحويل غير مستخدم: تأكيد ثم DELETE، وبعدها «تراجع» بيعيد إنشاءه بنفس البيانات", async () => {
    const dialog = await openDialog();
    fireEvent.click(dialog.getAllByRole("button", { name: "مسح" })[0]!);
    expect(dialog.getByText("تمسح التحويل ده؟")).toBeTruthy();
    expect(calls.some((c) => c.key === "DELETE /foundation/items/7/conversions/1")).toBe(false);
    fireEvent.click(dialog.getByRole("button", { name: "اه، امسح" }));
    await waitFor(() => expect(calls.some((c) => c.key === "DELETE /foundation/items/7/conversions/1")).toBe(true));
    fireEvent.click(await dialog.findByRole("button", { name: "تراجع" }));
    await waitFor(() => expect(calls.some((c) => c.key === "POST /foundation/items/7/conversions")).toBe(true));
    expect(calls.find((c) => c.key === "POST /foundation/items/7/conversions")!.body).toEqual({ fromUnit: "كرتونة", toUnit: "kg", factor: "12", confirmWarnings: true });
  });

  it("تعديل العامل لتحويل غير مستخدم من غير سبب، والمستخدم لازم سبب", async () => {
    const dialog = await openDialog();
    const edits = dialog.getAllByRole("button", { name: "تعديل" });
    fireEvent.click(edits[0]!);
    fireEvent.input(dialog.getAllByLabelText(/المعامل/)[0]!, { target: { value: "24" } });
    fireEvent.click(dialog.getByRole("button", { name: "احفظ" }));
    await waitFor(() => expect(calls.some((c) => c.key === "PATCH /foundation/items/7/conversions/1")).toBe(true));
    expect(calls.find((c) => c.key === "PATCH /foundation/items/7/conversions/1")!.body).toEqual({ factor: "24" });
  });

  it("تحويل مستخدم: زر الحفظ مقفول لحد ما يتكتب سبب", async () => {
    const dialog = await openDialog();
    fireEvent.click(dialog.getAllByRole("button", { name: "تعديل" })[1]!);
    const save = dialog.getByRole("button", { name: "احفظ" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.input(dialog.getByLabelText(/سبب التعديل/), { target: { value: "العامل غلط" } });
    await waitFor(() => expect((dialog.getByRole("button", { name: "احفظ" }) as HTMLButtonElement).disabled).toBe(false));
  });

  it("الإيقاف بيبعت active:false، والتفعيل بيبعت active:true", async () => {
    const dialog = await openDialog();
    fireEvent.click(dialog.getAllByRole("button", { name: "إيقاف" })[0]!);
    await waitFor(() => expect(calls.some((c) => c.key === "PATCH /foundation/items/7/conversions/1")).toBe(true));
    expect(calls.find((c) => c.key === "PATCH /foundation/items/7/conversions/1")!.body).toEqual({ active: false });
    await waitFor(() => expect((dialog.getByRole("button", { name: "تفعيل" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(dialog.getByRole("button", { name: "تفعيل" }));
    await waitFor(() => expect(calls.some((c) => c.key === "PATCH /foundation/items/7/conversions/3")).toBe(true));
    expect(calls.find((c) => c.key === "PATCH /foundation/items/7/conversions/3")!.body).toEqual({ active: true });
  });

  it("قالب جاهز بيعبّي الحقول، والتحذير بيظهر ويتأكد بزر «أضف رغم التحذير»", async () => {
    const dialog = await openDialog();
    fireEvent.click(dialog.getByRole("button", { name: "شكارة = 25" }));
    expect((dialog.getByLabelText(/من وحدة/) as HTMLInputElement).value).toBe("شكارة");
    postReply = () => json({ error: { code: "CONVERSION_INVALID", message: "x", details: { issues: [{ code: "FACTOR_HUGE", severity: "warn" }] } } }, 422);
    fireEvent.click(dialog.getByRole("button", { name: "إضافة تحويل" }));
    expect(await dialog.findByText(/المعامل كبير جدًا/)).toBeTruthy();
    postReply = () => json({ id: 10 }, 201);
    fireEvent.click(await dialog.findByRole("button", { name: "أضف رغم التحذير" }));
    await waitFor(() => expect(calls.filter((c) => c.key === "POST /foundation/items/7/conversions")).toHaveLength(2));
    expect((calls.filter((c) => c.key === "POST /foundation/items/7/conversions")[1]!.body as { confirmWarnings?: boolean }).confirmWarnings).toBe(true);
  });

  it("خطأ مانع (تكرار) بيتعرض وماينفعش تتأكد عليه", async () => {
    const dialog = await openDialog();
    fireEvent.click(dialog.getByRole("button", { name: "كرتونة = 12" }));
    postReply = () => json({ error: { code: "CONVERSION_INVALID", message: "x", details: { issues: [{ code: "DUPLICATE_PAIR", severity: "error" }] } } }, 422);
    fireEvent.click(dialog.getByRole("button", { name: "إضافة تحويل" }));
    expect(await dialog.findByText(/موجود بالفعل لنفس الصنف/)).toBeTruthy();
    expect(dialog.queryByRole("button", { name: "أضف رغم التحذير" })).toBeNull();
  });
});

describe("itemsCore: مساعدات التحويل", () => {
  it("بيقرا المشاكل من details.issues بس لو الكود صح", () => {
    expect(conversionIssuesOf({ code: "CONVERSION_INVALID", details: { issues: [{ code: "SAME_UNIT", severity: "error" }] } })).toHaveLength(1);
    expect(conversionIssuesOf({ code: "OTHER", details: { issues: [] } })).toBeNull();
    expect(conversionIssuesOf(null)).toBeNull();
    expect(hasConversionErrors([{ code: "FACTOR_ONE", severity: "warn" }])).toBe(false);
    expect(hasConversionErrors([{ code: "SAME_UNIT", severity: "error" }])).toBe(true);
  });
  it("قواعد الاستخدام والمسح", () => {
    expect(isConversionUsed({ recipeLines: 0, portalRecipes: 0 })).toBe(false);
    expect(isConversionUsed({ recipeLines: 0, portalRecipes: 1 })).toBe(true);
    expect(canDeleteConversion({ recipeLines: 1, portalRecipes: 0 })).toBe(false);
    expect(canDeleteConversion(undefined)).toBe(true);
  });
});
