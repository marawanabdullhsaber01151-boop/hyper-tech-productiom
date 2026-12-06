import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../design/components";
import { OrderFeedback } from "./screens/OrderFeedback";
import type { OrderBatch } from "./types";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const batch = (over: Partial<OrderBatch> = {}): OrderBatch => ({
  batchRef: "SO-1/ب", createdAt: "2026-12-01T00:00:00Z", overallStatus: "delivered" as OrderBatch["overallStatus"], items: [], review: null, canRate: true, feedback: null, ...over,
});
let calls: { url: string; method: string; body: unknown }[] = [];
beforeEach(() => {
  calls = [];
  sessionStorage.clear();
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return json({ data: { id: 1, isLow: true, replyHours: 24 } }, 201);
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const mount = (b: OrderBatch, onDone = () => undefined) => render(<ToastProvider><OrderFeedback batch={b} onDone={onDone} /></ToastProvider>);

describe("تقييم الطلب في البوابة", () => {
  it("مايظهرش لو مش مسموح التقييم", () => {
    const { container } = mount(batch({ canRate: false }));
    expect(container.querySelector(".pt-fb")).toBeNull();
  });
  it("بعد التقييم بيعرض للقراءة بس", () => {
    mount(batch({ feedback: { stars: 4, comment: "تمام", createdAt: "2026-12-02T00:00:00Z" } }));
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.getByText("تمام")).toBeTruthy();
  });
  it("الزرار معطّل لحد اختيار النجوم، والأسباب بتظهر للمنخفض بس", () => {
    mount(batch());
    expect((screen.getByRole("button", { name: /اختار عدد النجوم/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("group")).toBeNull();
    fireEvent.click(screen.getAllByRole("radio")[4]!);
    expect(screen.queryByRole("group")).toBeNull();
    fireEvent.click(screen.getAllByRole("radio")[1]!);
    expect(screen.getByRole("group")).toBeTruthy();
  });
  it("بيبعت للمسار الصح بالنجوم والأسباب والتعليق ويناديdone", async () => {
    const onDone = vi.fn();
    mount(batch(), onDone);
    fireEvent.click(screen.getAllByRole("radio")[0]!);
    fireEvent.click(screen.getByLabelText(/تأخير/));
    fireEvent.click(screen.getByRole("button", { name: /ابعت التقييم/ }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    const c = calls.find((x) => x.method === "POST")!;
    expect(c.url).toContain(`/portal/orders/${encodeURIComponent("SO-1/ب")}/feedback`);
    expect(c.body).toMatchObject({ stars: 1, reasons: ["late"] });
  });
});
