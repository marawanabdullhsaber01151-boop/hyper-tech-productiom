/**
 * T4-D (ADR 0089): منطق صافي لتسليم ناتج كروت التشغيل لمخزن وإقفال الوردية.
 * التسليم = سجل عهدة (الكمية «السليمة» راحت أنهي مخزن تحت التشغيل أو تام) من غير حركة مخزون،
 * لأن إضافة المخزون بتحصل مرة واحدة على مستوى الأمر وقت تأكيد التسليم (منع العدّ المزدوج).
 * الكميات نصوص بثلاث منازل وبتتحسب بأعداد صحيحة (milli).
 */
const MILLI = /^\d{1,11}(\.\d{1,3})?$/;

/** نص كمية → milli، أو null لو مش صالح (سالب/حروف/أكتر من 3 منازل). */
export function parseMilli(v: unknown): number | null {
  const s = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : "";
  if (!MILLI.test(s)) return null;
  return Math.round(Number(s) * 1000);
}
export const milliToStr = (m: number): string => (m / 1000).toFixed(3);

export type HandoverCode = "QTY_INVALID" | "NOTHING_TO_HAND" | "HANDOVER_EXCEEDS" | "CARD_NOT_DONE" | "CARD_CLOSED";

export function handoverError(a: { status: string; shiftClosureId: number | null; goodQty: string; handedMilli: number; qty: unknown }): { code: HandoverCode; message: string } | null {
  if (a.status !== "done") return { code: "CARD_NOT_DONE", message: "التسليم بعد إنهاء الكارت بس" };
  if (a.shiftClosureId !== null) return { code: "CARD_CLOSED", message: "وردية الكارت ده اتقفلت — التسليم اتقفل معاها" };
  const q = parseMilli(a.qty);
  if (q === null || q <= 0) return { code: "QTY_INVALID", message: "اكتب كمية صالحة أكبر من صفر (لحد 3 منازل)" };
  const good = parseMilli(a.goodQty) ?? 0;
  const remaining = good - a.handedMilli;
  if (remaining <= 0) return { code: "NOTHING_TO_HAND", message: "كل السليم من الكارت ده اتسلّم" };
  if (q > remaining) return { code: "HANDOVER_EXCEEDS", message: `المتبقي للتسليم ${milliToStr(remaining)} بس` };
  return null;
}

export type WarehouseCode = "WAREHOUSE_NOT_FOUND" | "WAREHOUSE_INACTIVE" | "WAREHOUSE_KIND_INVALID";
/** التسليم لمخزن «تحت التشغيل» أو «تام» فقط ومفعّل (الخام مالوش علاقة بناتج الإنتاج). */
export function handoverWarehouseError(w: { active: boolean; kind: string } | null | undefined): { code: WarehouseCode; message: string } | null {
  if (!w) return { code: "WAREHOUSE_NOT_FOUND", message: "المخزن غير موجود" };
  if (!w.active) return { code: "WAREHOUSE_INACTIVE", message: "المخزن موقوف" };
  if (w.kind !== "wip" && w.kind !== "finished") return { code: "WAREHOUSE_KIND_INVALID", message: "التسليم لمخزن «تحت التشغيل» أو «التام» بس" };
  return null;
}

export interface ClosureCard { id: number; cardNumber: string; goodQty: string; scrapQty: string; reworkQty: string; handedMilli: number; stoppageMinutes: number }
export interface Unhanded { id: number; cardNumber: string; remaining: string }

export function unhandedCards(cards: readonly ClosureCard[]): Unhanded[] {
  const out: Unhanded[] = [];
  for (const c of cards) {
    const rem = (parseMilli(c.goodQty) ?? 0) - c.handedMilli;
    if (rem > 0) out.push({ id: c.id, cardNumber: c.cardNumber, remaining: milliToStr(rem) });
  }
  return out;
}

export type ClosureCode = "NOTHING_TO_CLOSE" | "CARDS_RUNNING" | "OUTPUT_NOT_HANDED";
/** بوابة الإقفال بالترتيب: مفيش كروت شغّالة، فيه كروت خلصت، وكل السليم اتسلّم. */
export function closureGate(a: { running: number; cards: readonly ClosureCard[] }): { code: ClosureCode; message: string; unhanded?: Unhanded[] } | null {
  if (a.running > 0) return { code: "CARDS_RUNNING", message: `فيه ${a.running} كارت لسه شغّال في الوردية دي — أنهيه الأول` };
  if (a.cards.length === 0) return { code: "NOTHING_TO_CLOSE", message: "مفيش كروت منتهية تتقفل في الوردية دي" };
  const un = unhandedCards(a.cards);
  if (un.length > 0) return { code: "OUTPUT_NOT_HANDED", message: `فيه ${un.length} كارت سليمه لسه ما اتسلّمش لمخزن`, unhanded: un };
  return null;
}

export function closureTotals(cards: readonly ClosureCard[]) {
  let good = 0, scrap = 0, rework = 0, stop = 0;
  for (const c of cards) { good += parseMilli(c.goodQty) ?? 0; scrap += parseMilli(c.scrapQty) ?? 0; rework += parseMilli(c.reworkQty) ?? 0; stop += c.stoppageMinutes; }
  return { cardsCount: cards.length, goodQty: milliToStr(good), scrapQty: milliToStr(scrap), reworkQty: milliToStr(rework), stoppageMinutes: stop };
}
