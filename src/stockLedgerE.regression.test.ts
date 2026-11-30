import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");

describe("م-هـ: ربط المخازن بالدفتر", () => {
  const mig = read("migrations/0114_stock_ledger_link.sql");
  it("الهجرة: حساب 5160 وعمود لقطة التكلفة ومتوافقة مع القديم ومعاها Rollback", () => {
    expect(mig).toContain("'5160'");
    expect(mig).toContain("ADD COLUMN IF NOT EXISTS \"unit_cost\"");
    expect(mig).toContain("ON CONFLICT (\"code\") DO NOTHING");
    expect(mig).toContain("Rollback");
    expect(mig).not.toMatch(/DROP TABLE|NOT NULL DEFAULT/i);
  });
  const xfer = read("src/lib/warehouseTransfers.ts");
  const counts = read("src/lib/stockCounts.ts");
  it("القيد بيتكتب جوه نفس معاملة الاستلام والاعتماد (tx) مش بعدها", () => {
    expect(xfer).toContain("postTransferReclass(tx,");
    expect(counts).toContain("postCountAdjustment(tx,");
    const recv = xfer.slice(xfer.indexOf("export async function receiveTransfer"), xfer.indexOf("async function closeAll"));
    expect(recv.indexOf("postTransferReclass(tx,")).toBeGreaterThan(0);
    expect(recv.indexOf("postTransferReclass(tx,")).toBeLessThan(recv.indexOf("warehouse_transfers.received"));
    const appr = counts.slice(counts.indexOf("export async function approveCount"), counts.indexOf("export async function rejectCount"));
    expect(appr.indexOf("postCountAdjustment(tx,")).toBeGreaterThan(0);
    expect(appr.indexOf("postCountAdjustment(tx,")).toBeLessThan(appr.indexOf("stock_counts.approved"));
  });
  it("التحويل بيتقيّد بالكمية المستلمة فعلًا (مش المرسلة)، ومش على الرفض/الإلغاء", () => {
    expect(xfer).toContain("qty: qtyText(it.received)");
    const closeAll = xfer.slice(xfer.indexOf("async function closeAll"), xfer.indexOf("export async function rejectTransfer"));
    expect(closeAll).not.toContain("postTransferReclass");
  });
  const ledger = read("src/lib/stockLedger.ts");
  it("idempotent: قيد واحد لكل مصدر، ومقفول لو الترحيل التلقائي مش شغال", () => {
    expect(ledger).toContain("alreadyPosted(");
    expect(ledger).toContain("getAutoPostingStart(tx)");
    expect(ledger).toContain("SOURCE_STOCK_TRANSFER");
    expect(ledger).toContain("SOURCE_STOCK_COUNT");
  });
  it("لقطة التكلفة بتتسجّل على سطور التحويل حتى لو الترحيل مقفول", () => {
    const i = ledger.indexOf("unitCost: cost.get");
    expect(i).toBeGreaterThan(0);
    expect(i).toBeLessThan(ledger.indexOf("getAutoPostingStart(tx)"));
  });
  it("تقرير التقييم بيتجمّع حسب نوع المخزن، والواجهة بتعرف المصدرين الجداد", () => {
    const route = read("src/routes/ledger.ts");
    expect(route).toContain("left join stock_balances sb on sb.warehouse_id = w.id");
    expect(route).toContain("group by w.kind");
    const ui = read("web/src/staff/Ledger.tsx");
    expect(ui).toContain('"stock_transfer", "stock_count"');
    expect(ui).toContain('"credit_note"');
    const copy = read("web/src/copy/ledger.ts");
    expect(copy).toContain("lg.src.stock_transfer");
    expect(copy).toContain("lg.src.stock_count");
  });
});
