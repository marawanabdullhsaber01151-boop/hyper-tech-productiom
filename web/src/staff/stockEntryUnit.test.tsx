import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../design/components";
import { ItemEditor as ItemEditorRaw, MovementDialog as MovementDialogRaw } from "./StockDialogs";
import type { StockItem } from "./stockCore";

type P<T> = Parameters<T extends (p: infer A) => unknown ? (p: A) => unknown : never>[0];
const MovementDialog = (p: P<typeof MovementDialogRaw>) => <ToastProvider><MovementDialogRaw {...p} /></ToastProvider>;
const ItemEditor = (p: P<typeof ItemEditorRaw>) => <ToastProvider><ItemEditorRaw {...p} /></ToastProvider>;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const UNITS = [{ unit: "متر", stockPerUnit: "1.000000" }, { unit: "كيلو", stockPerUnit: "33.000000" }, { unit: "بكرة", stockPerUnit: "500.000000" }];
const ITEM_P: StockItem = { id: 7, code: "01012", name: "شعر نحاس", category: "raw_material", unit: "متر", qty: "100", reservedQty: "0", availableQty: "100", minQty: "0", unitPrice: "0" };
const ITEM: StockItem = { id: 7, code: "01012", name: "شعر نحاس", category: "raw_material", unit: "متر", qty: "100", reservedQty: "0", availableQty: "100", minQty: "0" };

beforeEach(() => {
  sessionStorage.clear();
  sessionStorage.setItem("hyper_erp_session", JSON.stringify({ token: "t", user: { id: 1, username: "u", fullName: "م", role: "chairman" } }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("استلام يدوي بوحدة بديلة (U6)", () => {
  it("بيعرض اختيار الوحدة ومعاينة بالمتر وبيبعت الوحدة المُدخلة للسيرفر", async () => {
    const posts: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") { posts.push(JSON.parse(String(init.body))); return json({ id: 1 }, 201); }
      if (String(url).includes("/entry-units")) return json(UNITS);
      return json({ data: [] });
    }));
    render(<MovementDialog item={ITEM} type="in" onClose={() => {}} onDone={() => {}} />);
    const sel = (await screen.findByLabelText(/وحدة الإدخال/)) as HTMLSelectElement;
    fireEvent.change(sel, { target: { value: "بكرة" } });
    fireEvent.input(screen.getByLabelText(/^الكمية/), { target: { value: "2" } });
    expect(await screen.findByText(/= 1,000 متر/)).toBeTruthy();
    fireEvent.input(screen.getByLabelText(/^السبب/), { target: { value: "استلام من مورد" } });
    fireEvent.click(screen.getByRole("button", { name: /سجّل الحركة/ }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ inventoryItemId: 7, movementType: "in", qty: "2", unit: "بكرة" });
  });

  it("صرف: التحقق من الرصيد بعد التحويل (كيلو → متر)", async () => {
    const posts: unknown[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") { posts.push(1); return json({ id: 1 }, 201); }
      return String(url).includes("/entry-units") ? json(UNITS) : json({ data: [] });
    }));
    render(<MovementDialog item={ITEM} type="out" onClose={() => {}} onDone={() => {}} />);
    fireEvent.change(await screen.findByLabelText(/وحدة الإدخال/), { target: { value: "كيلو" } });
    fireEvent.input(screen.getByLabelText(/^الكمية/), { target: { value: "4" } }); // 132 متر > 100
    fireEvent.input(screen.getByLabelText(/^السبب/), { target: { value: "استهلاك" } });
    fireEvent.click(screen.getByRole("button", { name: /سجّل الحركة/ }));
    expect(await screen.findByText(/الرصيد مش كفاية|مش كفاية|أكبر من الرصيد/)).toBeTruthy();
    expect(posts).toHaveLength(0);
  });

  it("صنف من غير وحدة بديلة: مفيش اختيار وحدة ولا حقل unit في الطلب", async () => {
    const posts: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") { posts.push(JSON.parse(String(init.body))); return json({ id: 1 }, 201); }
      return String(url).includes("/entry-units") ? json([]) : json({ data: [] });
    }));
    render(<MovementDialog item={ITEM} type="in" onClose={() => {}} onDone={() => {}} />);
    await waitFor(() => expect(screen.queryByLabelText(/وحدة الإدخال/)).toBeNull());
    fireEvent.input(screen.getByLabelText(/^الكمية/), { target: { value: "5" } });
    fireEvent.input(screen.getByLabelText(/^السبب/), { target: { value: "استلام" } });
    fireEvent.click(screen.getByRole("button", { name: /سجّل الحركة/ }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).not.toHaveProperty("unit");
  });
});

describe("صنف جديد: الرصيد الافتتاحي بوحدة بديلة (U6)", () => {
  it("بعد اختيار الصنف بتظهر وحدات الإدخال والرصيد بيتبعت بالوحدة المختارة", async () => {
    const posts: Array<{ url: string; body: Record<string, unknown> }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") { const body = JSON.parse(String(init.body)); posts.push({ url: String(url), body }); return json({ id: 55 }, 201); }
      if (String(url).includes("/inventory/link-options")) return json([{ id: 3, code: "01012", name: "شعر نحاس", itemType: "raw_material", baseUnit: "متر", minStock: "0", category: "raw_material", units: UNITS }]);
      return json({ data: [] });
    }));
    render(<ItemEditor suppliers={[]} onClose={() => {}} onSaved={() => {}} />);
    const link = (await screen.findByLabelText(/الصنف من البيانات الأساسية/)) as HTMLSelectElement;
    await waitFor(() => expect(link.querySelectorAll("option").length).toBeGreaterThan(1));
    fireEvent.change(link, { target: { value: "3" } });
    fireEvent.change(await screen.findByLabelText(/وحدة الإدخال/), { target: { value: "كيلو" } });
    fireEvent.input(screen.getByLabelText(/الكمية الافتتاحية/), { target: { value: "10" } });
    expect(await screen.findByText(/= 330 متر/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /احفظ/ }));
    await waitFor(() => expect(posts.length).toBe(2));
    expect(posts[1]!.url).toContain("/stock-movements");
    expect(posts[1]!.body).toMatchObject({ inventoryItemId: 55, qty: "10", unit: "كيلو" });
  });

  it("صنف مالوش وحدة بديلة: تلميح بإضافة تحويل في البيانات الأساسية", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => String(url).includes("/inventory/link-options")
      ? json([{ id: 4, code: "X1", name: "حبيبات", itemType: "raw_material", baseUnit: "كجم", minStock: "0", category: "raw_material", units: [] }])
      : json({ data: [] })));
    render(<ItemEditor suppliers={[]} onClose={() => {}} onSaved={() => {}} />);
    const link = (await screen.findByLabelText(/الصنف من البيانات الأساسية/)) as HTMLSelectElement;
    await waitFor(() => expect(link.querySelectorAll("option").length).toBeGreaterThan(1));
    fireEvent.change(link, { target: { value: "4" } });
    expect(await screen.findByText(/ضيف لها تحويل في «البيانات الأساسية»/)).toBeTruthy();
  });
});

describe("سعر الإدخال بالوحدات (U7)", () => {
  const setup = (posts: Array<Record<string, unknown>>, withUnits = UNITS) =>
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") { posts.push(JSON.parse(String(init.body))); return json({ id: 1 }, 201); }
      return String(url).includes("/entry-units") ? json({ units: withUnits, cost: null }) : json({ data: [] });
    }));

  it("سعر البكرة 2000 و3 بكرة: بيظهر سعر المتر والكيلو والإجمالي وبيتبعت السعر بوحدة الإدخال", async () => {
    const posts: Array<Record<string, unknown>> = [];
    setup(posts);
    render(<MovementDialog item={ITEM_P} type="in" onClose={() => {}} onDone={() => {}} />);
    fireEvent.change(await screen.findByLabelText(/وحدة الإدخال/), { target: { value: "بكرة" } });
    fireEvent.input(screen.getByLabelText(/^الكمية/), { target: { value: "3" } });
    fireEvent.input(screen.getByLabelText(/^سعر بكرة/), { target: { value: "2000" } });
    expect(await screen.findByText(/سعر متر: 4 جنيه/)).toBeTruthy();
    expect(screen.getByText(/سعر كيلو: 132 جنيه/)).toBeTruthy();
    expect(screen.getByText(/القيمة 6,000 جنيه/)).toBeTruthy();
    fireEvent.input(screen.getByLabelText(/^السبب/), { target: { value: "استلام" } });
    fireEvent.click(screen.getByRole("button", { name: /سجّل الحركة/ }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ qty: "3", unit: "بكرة", unitPrice: "2000" });
  });

  it("كتابة الإجمالي بتحسب سعر الوحدة (6000 ÷ 3 = 2000)", async () => {
    const posts: Array<Record<string, unknown>> = [];
    setup(posts, [{ unit: "متر", stockPerUnit: "1.000000" }, { unit: "بكرة", stockPerUnit: "200.000000" }]);
    render(<MovementDialog item={ITEM_P} type="in" onClose={() => {}} onDone={() => {}} />);
    fireEvent.change(await screen.findByLabelText(/وحدة الإدخال/), { target: { value: "بكرة" } });
    fireEvent.input(screen.getByLabelText(/^الكمية/), { target: { value: "3" } });
    fireEvent.input(screen.getByLabelText(/^الإجمالي/), { target: { value: "6000" } });
    expect(await screen.findByText(/سعر متر: 10 جنيه/)).toBeTruthy();
    expect((screen.getByLabelText(/^سعر بكرة/) as HTMLInputElement).value).toBe("2000");
    fireEvent.input(screen.getByLabelText(/^السبب/), { target: { value: "استلام" } });
    fireEvent.click(screen.getByRole("button", { name: /سجّل الحركة/ }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ unit: "بكرة", unitPrice: "2000" });
  });

  it("دور من غير صلاحية السعر: مفيش خانات سعر ولا unitPrice في الطلب", async () => {
    const posts: Array<Record<string, unknown>> = [];
    setup(posts);
    render(<MovementDialog item={ITEM} type="in" onClose={() => {}} onDone={() => {}} />);
    await screen.findByLabelText(/وحدة الإدخال/);
    expect(screen.queryByLabelText(/^الإجمالي/)).toBeNull();
    fireEvent.input(screen.getByLabelText(/^الكمية/), { target: { value: "1" } });
    fireEvent.input(screen.getByLabelText(/^السبب/), { target: { value: "استلام" } });
    fireEvent.click(screen.getByRole("button", { name: /سجّل الحركة/ }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).not.toHaveProperty("unitPrice");
  });

  it("الصرف مفيهوش سعر", async () => {
    setup([]);
    render(<MovementDialog item={ITEM_P} type="out" onClose={() => {}} onDone={() => {}} />);
    await screen.findByLabelText(/وحدة الإدخال/);
    expect(screen.queryByLabelText(/^الإجمالي/)).toBeNull();
  });

  it("صنف جديد: سعر البكرة بيتبعت مع وحدته (priceUnit) وسعر الرصيد الافتتاحي بوحدة الإدخال", async () => {
    const posts: Array<{ url: string; body: Record<string, unknown> }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") { posts.push({ url: String(url), body: JSON.parse(String(init.body)) }); return json({ id: 55 }, 201); }
      if (String(url).includes("/inventory/link-options")) return json([{ id: 3, code: "01012", name: "شعر نحاس", itemType: "raw_material", baseUnit: "متر", minStock: "0", category: "raw_material", units: [{ unit: "متر", stockPerUnit: "1.000000" }, { unit: "بكرة", stockPerUnit: "200.000000" }] }]);
      return json({ data: [] });
    }));
    render(<ItemEditor suppliers={[]} onClose={() => {}} onSaved={() => {}} />);
    const link = (await screen.findByLabelText(/الصنف من البيانات الأساسية/)) as HTMLSelectElement;
    await waitFor(() => expect(link.querySelectorAll("option").length).toBeGreaterThan(1));
    fireEvent.change(link, { target: { value: "3" } });
    fireEvent.change(await screen.findByLabelText(/وحدة الإدخال/), { target: { value: "بكرة" } });
    fireEvent.input(screen.getByLabelText(/الكمية الافتتاحية/), { target: { value: "3" } });
    fireEvent.input(screen.getByLabelText(/^سعر بكرة/), { target: { value: "2000" } });
    expect(await screen.findByText(/سعر متر: 10 جنيه/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /احفظ/ }));
    await waitFor(() => expect(posts.length).toBe(2));
    expect(posts[0]!.body).toMatchObject({ unitPrice: "2000", priceUnit: "بكرة" });
    expect(posts[1]!.body).toMatchObject({ inventoryItemId: 55, qty: "3", unit: "بكرة", unitPrice: "2000" });
  });
});
