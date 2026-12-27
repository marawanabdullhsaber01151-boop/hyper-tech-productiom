import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../design/components";
import { MyWork } from "./MyWork";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const base = { handedQty: "0.000", shiftClosureId: null as number | null, workflowOrderId: 3, batchId: 11, operationNo: 20, operationName: "ترميل", machineId: 2, workerId: 7, shiftCode: null, plannedQty: "100.000", goodQty: "0.000", scrapQty: "0.000", reworkQty: "0.000", startedAt: null, endedAt: null, cancelReason: null, stoppageMinutes: 0, openStoppageId: null, workerName: "أحمد", workerCode: "W-1", machineName: "ترميل 1", machineCode: "M-1", batchNumber: "B-1", orderNumber: "PO-3" };
let cards: unknown[] = [];
let linked = true;
let calls: string[] = [];
function stub() {
  calls = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).replace("/api/v1", "");
    const key = `${init?.method ?? "GET"} ${url.split("?")[0]}`;
    calls.push(key);
    if (key === "GET /job-cards/me") return json({ canManage: false, canOwn: true, workerLinked: linked });
    if (key === "GET /job-cards") return json({ data: cards });
    if (key === "GET /job-cards/handover-warehouses") return json({ data: [{ id: 7, name: "تحت التشغيل 1", kind: "wip" }] });
    if (key === "GET /job-cards/5/handovers") return json({ data: [] });
    if (key === "GET /job-cards/scrap-reasons") return json({ data: [{ id: 1, code: "flash", label: "زوائد", active: true, sortOrder: 10 }] });
    return json({ data: {} });
  }));
}
function login() {
  sessionStorage.clear();
  sessionStorage.setItem("hyper_erp_session", JSON.stringify({ token: "t", user: { id: 1, username: "u", fullName: "عامل", role: "production_operator" } }));
}
const mount = () => render(<ToastProvider><MyWork /></ToastProvider>);
afterEach(() => { cleanup(); vi.unstubAllGlobals(); cards = []; linked = true; });

describe("صفحة شغلي (عامل الإنتاج)", () => {
  it("بتطلب كروته بس (mine=1) وتعرض الشغّال قبل المتوزّع", async () => {
    cards = [{ ...base, id: 6, cardNumber: "JC-000006", status: "assigned" }, { ...base, id: 5, cardNumber: "JC-000005", status: "running", startedAt: "2026-12-27T08:00:00Z" }];
    login(); stub(); mount();
    await screen.findByText("JC-000005");
    const titles = screen.getAllByRole("article").map((a) => a.textContent ?? "");
    expect(titles[0]).toContain("JC-000005");
    expect(titles[1]).toContain("JC-000006");
    expect(calls).not.toContain("GET /production-workflow");
  });

  it("الإنهاء بيقرا أسباب الهالك من مسار كروت التشغيل (مش مسار الإنتاج) ويبعت السبب", async () => {
    cards = [{ ...base, id: 5, cardNumber: "JC-000005", status: "running", startedAt: "2026-12-27T08:00:00Z" }];
    login(); stub(); mount();
    fireEvent.click(await screen.findByRole("button", { name: "إنهاء" }));
    const dlg = await screen.findByRole("dialog");
    await waitFor(() => expect(calls).toContain("GET /job-cards/scrap-reasons"));
    expect(calls).not.toContain("GET /production-execution/scrap-reasons");
    expect(within(dlg).getAllByRole("textbox").length).toBeGreaterThan(0);
  });

  it("كارت فيه توقف مفتوح: «استئناف» بس من غير إنهاء", async () => {
    cards = [{ ...base, id: 5, cardNumber: "JC-000005", status: "running", startedAt: "2026-12-27T08:00:00Z", openStoppageId: 9 }];
    login(); stub(); mount();
    await screen.findByRole("button", { name: "استئناف" });
    expect(screen.queryByRole("button", { name: "إنهاء" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "استئناف" }));
    await waitFor(() => expect(calls).toContain("POST /job-cards/5/stoppage/end"));
  });

  it("حساب مش مربوط بعامل: تنبيه واضح بدل «مفيش شغل»", async () => {
    linked = false;
    login(); stub(); mount();
    await screen.findByText(/مش مربوط بعامل/);
    expect(screen.queryByText("مفيش شغل متوزّع عليك دلوقتي.")).toBeNull();
  });

  it("مفيش كروت: حالة فاضية", async () => {
    login(); stub(); mount();
    await screen.findByText("مفيش شغل متوزّع عليك دلوقتي.");
  });

  it("كارت خلص وفيه سليم ما اتسلّمش: قسم «محتاج تسليم» وزرار تسليم يبعت المخزن والكمية", async () => {
    cards = [{ ...base, id: 5, cardNumber: "JC-000005", status: "done", goodQty: "10.000", handedQty: "4.000" }];
    login(); stub(); mount();
    fireEvent.click(await screen.findByRole("button", { name: "تسليم" }));
    const dlg = await screen.findByRole("dialog");
    await waitFor(() => expect(calls).toContain("GET /job-cards/handover-warehouses"));
    const qty = within(dlg).getByDisplayValue("6.000") as HTMLInputElement;
    expect(qty).toBeTruthy();
    const sel = await within(dlg).findByRole("combobox");
    await within(dlg).findByRole("option", { name: "تحت التشغيل 1" });
    fireEvent.change(sel, { target: { value: "7" } });
    const go = within(dlg).getByRole("button", { name: "سجّل التسليم" }) as HTMLButtonElement;
    await waitFor(() => expect(go.disabled).toBe(false));
    fireEvent.click(go);
    await waitFor(() => expect(calls).toContain("POST /job-cards/5/handover"));
  });

  it("كارت اتسلّم كله: مفيش زرار تسليم", async () => {
    cards = [{ ...base, id: 5, cardNumber: "JC-000005", status: "done", goodQty: "10.000", handedQty: "10.000" }];
    login(); stub(); mount();
    await screen.findByText("JC-000005");
    expect(screen.queryByRole("button", { name: "تسليم" })).toBeNull();
  });
});
