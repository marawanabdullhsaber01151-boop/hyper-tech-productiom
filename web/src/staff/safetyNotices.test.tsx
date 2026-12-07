import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../design/components";
import { SafetyNotices } from "./SafetyNotices";
import type { NoticeDetail, NoticePage, Preview } from "./safetyNoticesCore";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const list: NoticePage = {
  next: null,
  items: [{ id: 7, lot: "LOT-77", kind: "recall", title: "دفعة فيها مشكلة", status: "sent", createdAt: "2026-12-01T10:00:00Z", sentAt: "2026-12-01T11:00:00Z", ackHours: 24, total: 3, acknowledged: 1, pending: 1, overdue: 1, pct: 33 }],
};
const detail = (over: Partial<NoticeDetail> = {}): NoticeDetail => ({
  id: 7, lot: "LOT-77", kind: "recall", title: "دفعة فيها مشكلة", body: "تفاصيل المشكلة", actionRequired: "أوقف البيع", ackHours: 24, status: "draft",
  createdAt: "2026-12-01T10:00:00Z", sentAt: null, closedAt: null, closeNote: null,
  manual: [{ orderNumber: "PO-9", customerName: "عميل مباشر", customerPhone: "010", productName: "م" }], recipients: [], held: ["PO-5"], unnotified: [], ...over,
});
const preview: Preview = { lot: "LOT-77", companies: [{ companyId: 1, company: "شركة س", orderNumbers: ["PO-1"] }], manual: [], held: [], totalOrders: 1 };

let calls: { url: string; method: string }[] = [];
let current: NoticeDetail = detail();
function login(role: string) {
  sessionStorage.clear();
  sessionStorage.setItem("hyper_erp_session", JSON.stringify({ token: "t", user: { id: 1, username: "u", fullName: "م", role } }));
}
beforeEach(() => {
  calls = [];
  current = detail();
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? "GET" });
    if (url.includes("/safety-notices/affected")) return json({ data: preview });
    if (/\/safety-notices\/7\/send$/.test(url)) return json({ data: { id: 7 } });
    if (/\/safety-notices\/7$/.test(url)) return json({ data: current });
    return json({ data: list });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const mount = () => render(<ToastProvider><SafetyNotices /></ToastProvider>);

describe("شاشة إشعارات السلامة (موظفين)", () => {
  it("بتعرض الإشعار وتقدّم الإقرارات والمتأخر", async () => {
    login("quality_engineer");
    mount();
    await waitFor(() => expect(screen.getAllByText("LOT-77").length).toBeGreaterThan(0));
    expect(screen.getAllByText(/1 من 3 أقرّوا/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/1 متأخر/).length).toBeGreaterThan(0);
  });
  it("مدير المبيعات بيتابع بس: مفيش زرار إشعار جديد", async () => {
    login("sales_manager");
    mount();
    await waitFor(() => expect(screen.getAllByText("LOT-77").length).toBeGreaterThan(0));
    expect(screen.queryByRole("button", { name: "إشعار جديد" })).toBeNull();
  });
  it("مسودة: التفاصيل بتحذّر من المحجوز وتعرض اليدوي، والإرسال بيطلب تأكيد قبل النداء", async () => {
    login("quality_engineer");
    current = detail({ status: "draft" });
    mount();
    await waitFor(() => expect(screen.getAllByText("LOT-77").length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByRole("button", { name: "التفاصيل" })[0]!);
    expect(await screen.findByText(/لسه في المصنع من نفس التشغيلة: PO-5/)).toBeTruthy();
    expect(screen.getByText(/PO-9/)).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "إرسال للعملاء" }));
    expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/send"))).toBe(false);
    fireEvent.click(await screen.findByRole("button", { name: "أيوه، ابعت" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/safety-notices/7/send"))).toBe(true));
  });
  it("مُرسل: بيعرض جدول العملاء وزرار الإقفال بسبب لازم 3 حروف", async () => {
    login("operations_manager");
    current = detail({
      status: "sent", held: [], manual: [],
      recipients: [{ companyId: 1, company: "شركة س", orderNumbers: ["PO-1"], state: "overdue", notifiedAt: "2026-12-01T11:00:00Z", ackDueAt: "2026-12-02T11:00:00Z", ackedAt: null, ackedBy: null, taskId: 4 }],
    });
    mount();
    await waitFor(() => expect(screen.getAllByText("LOT-77").length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByRole("button", { name: "التفاصيل" })[0]!);
    expect((await screen.findAllByText("شركة س")).length).toBeGreaterThan(0);
    fireEvent.click(await screen.findByRole("button", { name: "إقفال الإشعار" }));
    const confirm = await screen.findByRole("button", { name: "اقفل الإشعار" });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
  });
});
