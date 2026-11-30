/** @format */
// ربط المخازن بالدفتر (م-هـ). بتتنادى جوه معاملة المتصل نفسها: الحركة والقيد يتسجّلوا مع بعض أو يتلغوا مع بعض.
// لو الترحيل التلقائي مقفول (مفيش تاريخ بداية) القيد بيتخطّى من غير أي أثر، لكن لقطة التكلفة بتتسجّل دايمًا.
// idempotent: قيد واحد لكل مصدر (source_type + source_id) بقيد فريد في القاعدة.
import { and, eq, inArray } from "drizzle-orm";
import { glAccountsTable, glJournalEntriesTable, inventoryItemsTable, warehouseTransferLinesTable } from "../db/schema";
import { LedgerError, postJournalEntry } from "./ledger";
import { getAutoPostingStart, type AutoActor } from "./ledgerAuto";
import { lineTotalCents } from "./money";
import { todayCairo } from "./operationsCapacityCore";
import {
  SOURCE_STOCK_COUNT, SOURCE_STOCK_TRANSFER, adjustmentAccountCodes, adjustmentEntry, countAdjustment, reclassAccountCodes, reclassEntry, valueQuantities,
  type CountDiffLine,
} from "./stockLedgerCore";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Exec = any;

export async function accountIds(exec: Exec, codes: string[]): Promise<Map<string, number>> {
  const rows = (await exec.select({ id: glAccountsTable.id, code: glAccountsTable.code }).from(glAccountsTable).where(inArray(glAccountsTable.code, codes))) as Array<{ id: number; code: string }>;
  const map = new Map(rows.map((r) => [r.code, r.id]));
  for (const c of codes) if (!map.has(c)) throw new LedgerError("AUTO_ACCOUNT_MISSING", `حساب ${c} مش موجود في دليل الحسابات، وربط المخازن محتاجه (شغّل npm run db:migrate)`);
  return map;
}

export async function alreadyPosted(exec: Exec, sourceType: string, sourceId: string): Promise<boolean> {
  const [row] = await exec.select({ id: glJournalEntriesTable.id }).from(glJournalEntriesTable).where(and(eq(glJournalEntriesTable.sourceType, sourceType), eq(glJournalEntriesTable.sourceId, sourceId))).limit(1);
  return Boolean(row);
}

export interface TransferReclassInput {
  transferId: number;
  number: string | null;
  fromKind: string;
  toKind: string;
  lines: Array<{ itemId: number; qty: string }>;
}

/** استلام تحويل بين نوعين: يسجّل لقطة التكلفة على السطور، ولو الترحيل شغال يقيّد إعادة تصنيف بالكمية المستلمة فعلًا. */
export async function postTransferReclass(tx: Exec, input: TransferReclassInput, actor: AutoActor): Promise<{ posted: boolean; cents: bigint; unvalued: number }> {
  const received = input.lines.filter((l) => Number(l.qty) > 0);
  if (!received.length) return { posted: false, cents: 0n, unvalued: 0 };
  const items = (await tx.select({ id: inventoryItemsTable.id, avgCost: inventoryItemsTable.avgCost }).from(inventoryItemsTable).where(inArray(inventoryItemsTable.id, received.map((l) => l.itemId)))) as Array<{ id: number; avgCost: string }>;
  const cost = new Map(items.map((i) => [i.id, String(i.avgCost)]));
  for (const l of received) {
    await tx.update(warehouseTransferLinesTable).set({ unitCost: cost.get(l.itemId) ?? "0" }).where(and(eq(warehouseTransferLinesTable.transferId, input.transferId), eq(warehouseTransferLinesTable.itemId, l.itemId)));
  }
  const valued = valueQuantities(received.map((l) => ({ qty: l.qty, unitCost: cost.get(l.itemId) })), lineTotalCents);
  if (input.fromKind === input.toKind || valued.cents <= 0n) return { posted: false, cents: valued.cents, unvalued: valued.unvalued };
  const start = await getAutoPostingStart(tx);
  const today = todayCairo(new Date());
  if (!start || today < start) return { posted: false, cents: valued.cents, unvalued: valued.unvalued };
  const sourceId = String(input.transferId);
  if (await alreadyPosted(tx, SOURCE_STOCK_TRANSFER, sourceId)) return { posted: false, cents: valued.cents, unvalued: valued.unvalued };
  const ids = await accountIds(tx, reclassAccountCodes(input.fromKind, input.toKind));
  const label = input.number ?? `#${input.transferId}`;
  const lines = reclassEntry(input.fromKind, input.toKind, valued.cents, ids, label);
  if (!lines) return { posted: false, cents: valued.cents, unvalued: valued.unvalued };
  await postJournalEntry(tx, { entryDate: today, description: `إعادة تصنيف مخزون: تحويل ${label}`, lines, sourceType: SOURCE_STOCK_TRANSFER, sourceId, createdBy: actor.userId, createdByName: actor.username });
  return { posted: true, cents: valued.cents, unvalued: valued.unvalued };
}

export interface CountAdjustmentInput {
  countId: number;
  number: string | null;
  kind: string;
  lines: CountDiffLine[];
}

/** اعتماد جرد: يقيّد صافي الفرق بقيمة اللقطة المعتمدة (مدين/دائن حساب مخزون النوع مقابل فروق الجرد). */
export async function postCountAdjustment(tx: Exec, input: CountAdjustmentInput, actor: AutoActor): Promise<{ posted: boolean; netCents: bigint }> {
  const adj = countAdjustment(input.lines, lineTotalCents);
  const netCents = adj.gainCents - adj.lossCents;
  if (netCents === 0n) return { posted: false, netCents };
  const start = await getAutoPostingStart(tx);
  const today = todayCairo(new Date());
  if (!start || today < start) return { posted: false, netCents };
  const sourceId = String(input.countId);
  if (await alreadyPosted(tx, SOURCE_STOCK_COUNT, sourceId)) return { posted: false, netCents };
  const ids = await accountIds(tx, adjustmentAccountCodes(input.kind));
  const label = input.number ?? `#${input.countId}`;
  const lines = adjustmentEntry(input.kind, adj, ids, label);
  if (!lines) return { posted: false, netCents };
  await postJournalEntry(tx, { entryDate: today, description: `تسوية جرد ${label}`, lines, sourceType: SOURCE_STOCK_COUNT, sourceId, createdBy: actor.userId, createdByName: actor.username });
  return { posted: true, netCents };
}
