/**
 * ADR 0076 — ربط «البيانات الأساسية» بالمخزن والوصفات: دوال صرف (بدون قاعدة بيانات).
 * أي تعديل على صنف أساسي (اسم، كود، حد أدنى، وحدة) بيتنقل لأصناف المخزن المربوطة ولوصفات الصنف وأسماء مكوّناته،
 * ومابيلمسش أوامر الإنتاج الشغالة (هي لقطة وقت الإنشاء).
 */
import { unitKey } from "./unitConversionCore";

export interface FoundationSnapshot { code: string; name: string; baseUnit: string; minStock: string }

export interface SyncPlan {
  nameChanged: boolean;
  codeChanged: boolean;
  minChanged: boolean;
  unitChanged: boolean;
}

/** إيه اللي اتغيّر فعلًا (الوحدة بتتقارن بمفتاح موحّد: «كرتونه» = «كرتونة» مش تغيير). */
export function planSync(before: FoundationSnapshot, after: FoundationSnapshot): SyncPlan {
  return {
    nameChanged: before.name.trim() !== after.name.trim(),
    codeChanged: before.code.trim() !== after.code.trim(),
    minChanged: Number(before.minStock) !== Number(after.minStock),
    unitChanged: unitKey(before.baseUnit) !== unitKey(after.baseUnit),
  };
}
export const hasAnySync = (p: SyncPlan): boolean => p.nameChanged || p.codeChanged || p.minChanged || p.unitChanged;

export type UnitBlockReason = "STOCK_ON_HAND" | "OPEN_PURCHASE" | "OPEN_PRODUCTION";
export interface UnitBlock { reason: UnitBlockReason; count: number; examples: string[] }

export const UNIT_BLOCK_MESSAGES: Record<UnitBlockReason, string> = {
  STOCK_ON_HAND: "في رصيد أو محجوز أو حجر على الصنف في المخزن: تغيير الوحدة هيخلي الأرقام تتقرا بوحدة غلط",
  OPEN_PURCHASE: "في أوامر شراء مفتوحة بالصنف بالوحدة القديمة",
  OPEN_PRODUCTION: "في أوامر إنتاج شغّالة بتستخدم الصنف (خامة أو ناتج) بالوحدة القديمة",
};

/** رسالة واحدة مفهومة لو الوحدة مش ينفع تتغيّر دلوقتي. */
export function unitBlockMessage(blocks: readonly UnitBlock[]): string {
  const parts = blocks.map((b) => `${UNIT_BLOCK_MESSAGES[b.reason]} (${b.count}${b.examples.length ? `: ${b.examples.join("، ")}` : ""})`);
  return `ماينفعش تغيّر وحدة الصنف دلوقتي: ${parts.join(" — ")}. صفّر الرصيد وأقفل الأوامر المفتوحة الأول، أو أضف تحويل بين الوحدتين.`;
}
