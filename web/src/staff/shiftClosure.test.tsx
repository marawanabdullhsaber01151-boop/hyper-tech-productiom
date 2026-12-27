import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../design/components";
import { ShiftClosure } from "./ShiftClosure";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const totals = { cardsCount: 1, goodQty: "10.000", scrapQty: "0.000", reworkQty: "0.000", stoppageMinutes: 0 };
let preview: unknown;
let calls: Array<{ key: string; body: unknown }> = [];
function stub() {
  calls = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${String(input).split("?")[0]!.replace("/api/v1", "")}`;
    calls.push({ key, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (key === "GET /shift-closures/preview") return json(preview);
    if (key === "GET /shift-closures") return json({ data: [{ id: 1, closureNumber: "SC-000001", closureDate: "2026-12-26", shiftCode: null, cardsCount: 3, goodQty: "30.000", scrapQty: "1.000" }] });
    if (key === "GET /job-cards/handover-warehouses") return json({ data: [{ id: 7, name: "تام 1", kind: "finished" }] });
    if (key === "GET /job-cards/5/handovers") return json({ data: [] });
    return json({ data: {} }, key.startsWith("POST") ? 201 : 200);
  }));
}
function login() {
  sessionStorage.clear();
  sessionStorage.setItem("hyper_erp_session", JSON.stringify({ token: "t", user: { id: 1, username: "u", fullName: "مشرف", role: "supervisor" } }));
}
const mount = () => render(<ToastProvider><ShiftClosure /></ToastProvider>);
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("إقفال الوردية", () => {
  it("سليم ما اتسلّمش: تحذير + زرار الإقفال مقفول + زرار تسليم على الكارت", async () => {
    preview = { date: "2026-12-27", running: 0, cards: [{ id: 5, cardNumber: "JC-000005", workerName: "أحمد", goodQty: "10.000", handedQty: "4.000" }], totals, gate: { code: "OUTPUT_NOT_HANDED", message: "x" } };
    login(); stub(); mount();
    await screen.findByText(/سليمها لسه ما اتسلّمش/);
    expect((screen.getByRole("button", { name: "اقفل الوردية" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("button", { name: "تسليم" })).toBeTruthy();
    expect(await screen.findByText("SC-000001")).toBeTruthy();
  });

  it("كله اتسلّم: الإقفال شغّال وبيبعت التاريخ", async () => {
    preview = { date: "2026-12-27", running: 0, cards: [{ id: 5, cardNumber: "JC-000005", workerName: "أحمد", goodQty: "10.000", handedQty: "10.000" }], totals, gate: null };
    login(); stub(); mount();
    await screen.findByText("JC-000005");
    expect(screen.queryByRole("button", { name: "تسليم" })).toBeNull();
    const close = screen.getByRole("button", { name: "اقفل الوردية" }) as HTMLButtonElement;
    await waitFor(() => expect(close.disabled).toBe(false));
    fireEvent.click(close);
    await waitFor(() => expect(calls.some((c) => c.key === "POST /shift-closures" && (c.body as { closureDate: string }).closureDate === "2026-12-27")).toBe(true));
  });

  it("كارت شغّال: بوابة CARDS_RUNNING والإقفال مقفول", async () => {
    preview = { date: "2026-12-27", running: 2, cards: [], totals: { ...totals, cardsCount: 0 }, gate: { code: "CARDS_RUNNING", message: "x" } };
    login(); stub(); mount();
    await screen.findByText(/كروت لسه شغّالة/);
    expect((screen.getByRole("button", { name: "اقفل الوردية" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
