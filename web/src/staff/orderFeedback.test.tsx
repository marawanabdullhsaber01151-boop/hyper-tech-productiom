import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../design/components";
import { OrderFeedback } from "./OrderFeedback";
import type { FeedbackPage, FeedbackRow } from "./orderFeedbackCore";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const row = (id: number, over: Partial<FeedbackRow> = {}): FeedbackRow => ({
  id, batchRef: `B-${id}`, companyId: 1, company: `شركة ${id}`, ratedBy: "أحمد", stars: 2, reasons: ["late"], comment: null,
  isLow: true, createdAt: "2026-12-01T10:00:00Z", taskId: 5, followup: "overdue", dueAt: "2026-12-02T10:00:00Z", resultNote: null, ...over,
});
const page = (items: FeedbackRow[], next: number | null = null): FeedbackPage => ({
  items, next, lowStars: 3, replyHours: 24,
  summary: { count: items.length, average: 2.5, low: items.length, distribution: { "1": 0, "2": items.length, "3": 0, "4": 0, "5": 0 } },
});
let urls: string[] = [];
function stub(p: FeedbackPage) {
  urls = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    urls.push(String(input));
    return json({ data: p });
  }));
}
beforeEach(() => {
  sessionStorage.clear();
  sessionStorage.setItem("hyper_erp_session", JSON.stringify({ token: "t", user: { id: 1, username: "u", fullName: "م", role: "sales_manager" } }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("شاشة شكاوى وتقييمات العملاء", () => {
  it("بتعرض الصفوف وحالة المتابعة", async () => {
    stub(page([row(1), row(2, { followup: "done", resultNote: "اتحلّت" })]));
    render(<ToastProvider><OrderFeedback /></ToastProvider>);
    await waitFor(() => expect(screen.getAllByText("شركة 1").length).toBeGreaterThan(0));
    expect(screen.getAllByText("شركة 2").length).toBeGreaterThan(0);
  });
  it("فلتر الشكاوى بيطلب low=1", async () => {
    stub(page([row(1)]));
    render(<ToastProvider><OrderFeedback /></ToastProvider>);
    await waitFor(() => expect(screen.getAllByText("شركة 1").length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole("button", { name: /الشكاوى بس/ }));
    await waitFor(() => expect(urls.some((u) => u.includes("low=1"))).toBe(true));
  });
  it("القائمة الفاضية بتظهر رسالة", async () => {
    stub(page([]));
    render(<ToastProvider><OrderFeedback /></ToastProvider>);
    await waitFor(() => expect(screen.getByText(/مفيش تقييمات لسه/)).toBeTruthy());
  });
});
