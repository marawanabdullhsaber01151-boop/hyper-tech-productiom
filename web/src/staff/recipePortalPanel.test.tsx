import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RecipePortalPanel } from "./RecipePortalPanel";

const calls: string[] = [];
function stub(lengths: string[]) {
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const m = init?.method ?? "GET";
    calls.push(`${m} ${String(url).replace(/^.*\/api\/v1/, "")} ${init?.body ?? ""}`);
    return new Response(JSON.stringify({ data: m === "GET" ? lengths : lengths }), { status: 200, headers: { "content-type": "application/json" } });
  }));
}
const act = { run: async <T,>(fn: () => Promise<T>) => fn(), busy: false };
afterEach(() => { cleanup(); calls.length = 0; vi.unstubAllGlobals(); });

describe("RecipePortalPanel", () => {
  it("الوسيط داخلي: مفيش تحكم", () => {
    stub([]);
    render(<RecipePortalPanel recipeId={1} visible={false} internal canEdit act={act} onChanged={() => {}} />);
    expect(screen.getByText(/منتج وسيط/)).toBeTruthy();
    expect(screen.queryByText("حفظ الأطوال")).toBeNull();
  });
  it("بيحمّل الأطوال ويحفظها مرتبة، ويرفض الطول الغلط", async () => {
    stub(["1.500", "3.000"]);
    render(<RecipePortalPanel recipeId={7} visible canEdit act={act} internal={false} onChanged={() => {}} />);
    const input = (await screen.findByDisplayValue("1.5، 3")) as HTMLInputElement;
    fireEvent.input(input, { target: { value: "5، 2" } });
    fireEvent.click(screen.getByRole("button", { name: "حفظ الأطوال" }));
    await waitFor(() => expect(calls.some((c) => c.startsWith("PUT /bom/7/lengths") && c.includes('"lengths":["2","5"]'))).toBe(true));
    fireEvent.input(input, { target: { value: "x" } });
    expect((screen.getByRole("button", { name: "حفظ الأطوال" }) as HTMLButtonElement).disabled).toBe(true);
  });
  it("للقراءة فقط: مفيش زرار حفظ", async () => {
    stub([]);
    render(<RecipePortalPanel recipeId={7} visible canEdit={false} internal={false} act={act} onChanged={() => {}} />);
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    expect(screen.queryByRole("button", { name: "حفظ الأطوال" })).toBeNull();
  });
});
