/** @format */
// ربط المخازن بالدفتر (م-هـ): قواعد نقية من غير قاعدة بيانات.
// المبادئ (معيار المحاسبة المصري رقم 2 «المخزون» = IAS 2، وCOSO/ISA 501 لجرد المخزون):
//  1) تقييم المخزون بمتوسط التكلفة المرجّح، وانتقال الصنف بين أنواع المخازن «إعادة تصنيف» بين حسابات أصول: مدين/دائن بنفس القيمة، من غير أي أثر على الأرباح.
//  2) فروق الجرد (عجز/زيادة) بتتقيّد في حساب مصروف مستقل ومرئي، بعد اعتماد مستند وسبب، بنفس القيمة اللي اتوافق عليها.
//  3) كل المبالغ أعداد صحيحة بالقروش (BigInt)، والتقريب مرة واحدة لكل سطر، فمفيش كسور عايمة.
import type { EntryLineInput } from "./ledgerCore";
import { centsDecimal } from "./ledgerAutoCore";

export type StockKind = "raw" | "wip" | "finished";

/** حساب المخزون لكل نوع مخزن (مش لكل فئة صنف: الخام ممكن يبقى في تحت التشغيل). */
export const STOCK_ACCOUNT_BY_KIND: Record<StockKind, string> = { raw: "1150", wip: "1160", finished: "1170" };
export const STOCK_VARIANCE_ACCOUNT = "5160";
export const SOURCE_STOCK_TRANSFER = "stock_transfer";
export const SOURCE_STOCK_COUNT = "stock_count";

export const stockAccountOfKind = (kind: string): string => STOCK_ACCOUNT_BY_KIND[kind as StockKind] ?? STOCK_ACCOUNT_BY_KIND.raw;
export const isKnownKind = (kind: string): kind is StockKind => kind in STOCK_ACCOUNT_BY_KIND;

type LineCents = (qty: string, price: string) => bigint;

export interface CostedQty { qty: string; unitCost: string | null | undefined }

/** قيمة الكميات بمتوسط التكلفة. صنف من غير تكلفة (صفر/فاضي) مابيتقيّدش بصفر، بيتعدّ «غير مقيَّم». */
export function valueQuantities(lines: readonly CostedQty[], lineCents: LineCents): { cents: bigint; unvalued: number } {
  let cents = 0n;
  let unvalued = 0;
  for (const l of lines) {
    if (Number(l.qty) <= 0) continue;
    const cost = l.unitCost === null || l.unitCost === undefined ? "0" : String(l.unitCost);
    if (!(Number(cost) > 0)) {
      unvalued++;
      continue;
    }
    cents += lineCents(l.qty, cost);
  }
  return { cents, unvalued };
}

/** إعادة تصنيف مخزون بين نوعين: مدين حساب المستلم، دائن حساب المرسل. نفس النوع أو قيمة صفر = من غير قيد. */
export function reclassEntry(fromKind: string, toKind: string, cents: bigint, ids: ReadonlyMap<string, number>, memo: string): EntryLineInput[] | null {
  if (cents <= 0n || fromKind === toKind) return null;
  const from = stockAccountOfKind(fromKind);
  const to = stockAccountOfKind(toKind);
  if (from === to) return null;
  const amount = centsDecimal(cents);
  return [{ accountId: ids.get(to)!, debit: amount, memo }, { accountId: ids.get(from)!, credit: amount, memo }];
}

export interface CountDiffLine { systemQty: string; countedQty: string | null; unitCost: string | null | undefined }
export interface CountAdjustment { gainCents: bigint; lossCents: bigint; unvalued: number }

/** زيادة وعجز الجرد بالقروش من لقطة التكلفة اللي اتوافق عليها (مش من متوسط اليوم). */
export function countAdjustment(lines: readonly CountDiffLine[], lineCents: LineCents): CountAdjustment {
  let gainCents = 0n;
  let lossCents = 0n;
  let unvalued = 0;
  for (const l of lines) {
    if (l.countedQty === null) continue;
    const delta = Math.round(Number(l.countedQty) * 1000) - Math.round(Number(l.systemQty) * 1000);
    if (delta === 0) continue;
    const abs = (Math.abs(delta) / 1000).toFixed(3);
    const v = valueQuantities([{ qty: abs, unitCost: l.unitCost }], lineCents);
    unvalued += v.unvalued;
    if (delta > 0) gainCents += v.cents;
    else lossCents += v.cents;
  }
  return { gainCents, lossCents, unvalued };
}

/** قيد تسوية جرد بالصافي: صافي زيادة = مدين المخزون/دائن فروق الجرد، وصافي عجز = العكس. الصفر = من غير قيد. */
export function adjustmentEntry(kind: string, adj: Pick<CountAdjustment, "gainCents" | "lossCents">, ids: ReadonlyMap<string, number>, memo: string): EntryLineInput[] | null {
  const net = adj.gainCents - adj.lossCents;
  if (net === 0n) return null;
  const stock = ids.get(stockAccountOfKind(kind))!;
  const variance = ids.get(STOCK_VARIANCE_ACCOUNT)!;
  const amount = centsDecimal(net > 0n ? net : -net);
  return net > 0n
    ? [{ accountId: stock, debit: amount, memo }, { accountId: variance, credit: amount, memo }]
    : [{ accountId: variance, debit: amount, memo }, { accountId: stock, credit: amount, memo }];
}

/** حسابات القيد المطلوبة (عشان نجيب IDs مرة واحدة). */
export const reclassAccountCodes = (fromKind: string, toKind: string): string[] => [stockAccountOfKind(fromKind), stockAccountOfKind(toKind)];
export const adjustmentAccountCodes = (kind: string): string[] => [stockAccountOfKind(kind), STOCK_VARIANCE_ACCOUNT];
