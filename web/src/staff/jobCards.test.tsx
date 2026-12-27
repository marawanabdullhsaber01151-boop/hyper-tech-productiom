import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../design/components";
import { JobCards } from "./JobCards";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const CARD = { id: 5, cardNumber: "JC-000005", workflowOrderId: 3, batchId: 11, operationNo: 20, operationName: "ترميل", machineId: 2, workerId: 7, shiftCode: null, plannedQty: "100.000", goodQty: "0.000", scrapQty: "0.000", reworkQty: "0.000", status: "assigned", stoppageMinutes: 0, openStoppageId: null, startedAt: null, endedAt: null, cancelReason: null, workerName: "أحمد", workerCode: "W1", machineName: "مكبس", machineCode: "M2", batchNumber: "B-11", orderNumber: "PO-3" };
let cards: unknown[] = [CARD];
let canManage = true;
let calls: Array<{ key: string; body: unknown }> = [];
function stub() {
  calls = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${String(input).split("?")[0]!.replace("/api/v1", "")}`;
    calls.push({ key, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (key === "GET /job-cards/me") return json({ canManage, canOwn: !canManage });
    if (key === "GET /job-cards") return json({ data: cards });
    if (key === "GET /production-workflow") return json({ data: [{ id: 3, orderNumber: "PO-3", productName: "مشترك", workflowStatus: "in_production" }], stats: {} });
    if (key === "GET /production-execution/scrap-reasons") return json({ data: [{ id: 1, code: "flash", label: "زوائد", active: true, sortOrder: 10 }] });
    return json({ data: {} });
  }));
}
function login() {
  sessionStorage.clear();
  sessionStorage.setItem("hyper_erp_session", JSON.stringify({ token: "t", user: { id: 1, username: "u", fullName: "مستخدم", role: "supervisor" } }));
}
const mount = () => render(<ToastProvider><JobCards /></ToastProvider>);
afterEach(() => { cleanup(); vi.unstubAllGlobals(); cards = [CARD]; canManage = true; });

describe("تبويب كروت التشغيل", () => {
  it("البدء مقفول لحد تأكيد فحص الأدوات، وبعدها PATCH بـ toolsChecked", async () => {
    login(); stub(); mount();
    await screen.findByText("JC-000005");
    fireEvent.click(await screen.findByRole("button", { name: "بدء" }));
    const dlg = await screen.findByRole("dialog");
    const go = within(dlg).getByRole("button", { name: "بدء" }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    fireEvent.click(within(dlg).getByRole("checkbox"));
    await waitFor(() => expect(go.disabled).toBe(false));
    fireEvent.click(go);
    await waitFor(() => expect(calls.some((c) => c.key === "PATCH /job-cards/5/start" && (c.body as { toolsChecked: boolean }).toolsChecked === true)).toBe(true));
  });

  it("إنهاء الكارت: الهالك محتاج سبب قبل الحفظ، والجسم بيتبعت بالسبب", async () => {
    cards = [{ ...CARD, status: "running", startedAt: "2026-12-26T08:00:00Z" }];
    login(); stub(); mount();
    fireEvent.click(await screen.findByRole("button", { name: "إنهاء" }));
    const dlg = await screen.findByRole("dialog");
    const save = within(dlg).getByRole("button", { name: "تسجيل وإنهاء" }) as HTMLButtonElement;
    fireEvent.input(within(dlg).getByLabelText("الكمية الجيدة"), { target: { value: "90" } });
    fireEvent.input(within(dlg).getByLabelText("الهالك"), { target: { value: "2" } });
    await waitFor(() => expect(save.disabled).toBe(true));
    await within(dlg).findByRole("option", { name: "زوائد" });
    fireEvent.change(within(dlg).getByLabelText("سبب الهالك"), { target: { value: "flash" } });
    await waitFor(() => expect(save.disabled).toBe(false));
    fireEvent.click(save);
    await waitFor(() => expect(calls.some((c) => c.key === "PATCH /job-cards/5/finish" && JSON.stringify(c.body) === JSON.stringify({ goodQty: "90", scrapQty: "2", reworkQty: "0", scrapReasonCode: "flash" }))).toBe(true));
  });

  it("توقف الماكينة: السبب إجباري، والكارت المتوقف فيه استئناف بس (من غير إنهاء)", async () => {
    cards = [{ ...CARD, status: "running", startedAt: "2026-12-26T08:00:00Z" }];
    login(); stub(); mount();
    fireEvent.click(await screen.findByRole("button", { name: "توقف" }));
    const dlg = await screen.findByRole("dialog");
    const go = within(dlg).getByRole("button", { name: "توقف" }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    fireEvent.change(within(dlg).getByLabelText("سبب التوقف"), { target: { value: "mechanical_failure" } });
    await waitFor(() => expect(go.disabled).toBe(false));
    fireEvent.click(go);
    await waitFor(() => expect(calls.some((c) => c.key === "POST /job-cards/5/stoppage" && (c.body as { reasonCode: string }).reasonCode === "mechanical_failure")).toBe(true));
  });

  it("كارت متوقف: زرار استئناف بيبعت end ومفيش إنهاء ولا إلغاء", async () => {
    cards = [{ ...CARD, status: "running", startedAt: "2026-12-26T08:00:00Z", openStoppageId: 9 }];
    login(); stub(); mount();
    await screen.findByText("JC-000005");
    expect(screen.queryByRole("button", { name: "إنهاء" })).toBeNull();
    expect(screen.queryByRole("button", { name: "إلغاء" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "استئناف" }));
    await waitFor(() => expect(calls.some((c) => c.key === "POST /job-cards/5/stoppage/end")).toBe(true));
  });

  it("العامل بحسابه: مفيش زرار توزيع ولا إلغاء", async () => {
    canManage = false;
    login(); stub(); mount();
    await screen.findByText("JC-000005");
    expect(screen.queryByRole("button", { name: "توزيع شغل جديد" })).toBeNull();
    expect(screen.queryByRole("button", { name: "إلغاء" })).toBeNull();
    expect(screen.getByRole("button", { name: "بدء" })).toBeTruthy();
  });
});
