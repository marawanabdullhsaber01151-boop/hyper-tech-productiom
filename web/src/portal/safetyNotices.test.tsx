// lesson:L6
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../design/components";
import { SafetyNotices } from "./screens/SafetyNotices";
import { pendingNotices, type PortalNotice } from "./safetyCore";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const notice = (over: Partial<PortalNotice> = {}): PortalNotice => ({
  id: 3, lot: "LOT-3", kind: "recall", title: "استدعاء دفعة", body: "تفاصيل", actionRequired: "أوقف البيع", orderNumbers: ["PO-1", "PO-2"],
  state: "pending", notifiedAt: "2026-12-01T10:00:00Z", ackDueAt: "2026-12-02T10:00:00Z", ackedAt: null, ackedBy: null, ...over,
});
let items: PortalNotice[] = [];
let calls: { url: string; method: string }[] = [];
beforeEach(() => {
  calls = [];
  sessionStorage.clear();
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method ?? "GET" });
    if ((init?.method ?? "GET") === "POST") {
      items = items.map((n) => ({ ...n, state: "acknowledged", ackedAt: "2026-12-01T12:00:00Z", ackedBy: "منى" }));
      return json({ data: { id: 3, alreadyAcknowledged: false } });
    }
    return json({ data: { items } });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const mount = () => render(<ToastProvider><SafetyNotices /></ToastProvider>);

describe("إشعارات السلامة في البوابة", () => {
  it("العدّاد بيحسب غير المُقَرّ بيه (المتأخر بيتحسب)", () => {
    expect(pendingNotices([{ state: "pending" }, { state: "overdue" }, { state: "acknowledged" }])).toBe(2);
    expect(pendingNotices([])).toBe(0);
  });
  it("بيعرض التشغيلة والطلبات والمطلوب، والإقرار بيتبعت وبيختفي الزرار", async () => {
    items = [notice()];
    mount();
    expect(await screen.findByText("استدعاء دفعة")).toBeTruthy();
    expect(screen.getByText(/PO-1، PO-2/)).toBeTruthy();
    expect(screen.getByText(/أوقف البيع/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "أقرّ بالاستلام" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/portal/safety-notices/3/ack"))).toBe(true));
    expect(await screen.findByText(/بواسطة منى/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /أقرّ بالاستلام/ })).toBeNull();
  });
  it("المتأخر بيظهر تنبيه، والمُقَرّ بيه من غير زرار", async () => {
    items = [notice({ id: 3, state: "overdue" }), notice({ id: 4, title: "تنبيه تاني", state: "acknowledged", ackedAt: "2026-12-01T12:00:00Z", ackedBy: null })];
    mount();
    expect(await screen.findByText("عدّى موعد الإقرار")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "أقرّ بالاستلام" }).length).toBe(1);
  });
  it("فاضي = رسالة", async () => {
    items = [];
    mount();
    expect(await screen.findByText(/مفيش إشعارات سلامة/)).toBeTruthy();
  });
});
