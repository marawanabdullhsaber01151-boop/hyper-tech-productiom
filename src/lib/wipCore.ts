/** @format */
// المنتج الوسيط (تحت التشغيل): قواعد نقية. مسار منفصل عن المنتج التام: بياناته الأساسية، ووصفته، وأمر إنتاجه الداخلي، ومخزنه.
// المرجع: Odoo (multilevel BoM: الوسيط له BoM مستقل ويدخل كمكوّن)، ERPNext (Sub-assembly)، IAS 2 (الإنتاج تحت التشغيل صنف مستقل).

/** أنواع الأصناف اللي ليها وصفة تصنيع: التام والوسيط. */
export const RECIPE_ITEM_TYPES = ["finished_good", "wip"] as const;
export const WIP_ITEM_TYPE = "wip";
/** فئة صنف المخزون اللي بتحدد مخزن تحت التشغيل (نفس DEFAULT_KIND_OF في المخازن). */
export const WIP_INVENTORY_CATEGORY = "wip";

export const isRecipeItemType = (t: string | null | undefined): boolean => !!t && (RECIPE_ITEM_TYPES as readonly string[]).includes(t);
export const isWipType = (t: string | null | undefined): boolean => t === WIP_ITEM_TYPE;

/** تغيير ربط وصفة من تام لوسيط (أو العكس) ممنوع لو الوصفة اتستخدمت: أوامرها القديمة نوعها اتحدد خلاص. */
export function kindChangeBlocked(before: string | null | undefined, after: string | null | undefined, inUse: boolean): boolean {
  return inUse && isWipType(before) !== isWipType(after);
}

export const KIND_CHANGE_MESSAGE = "الوصفة دي اتستخدمت في أوامر إنتاج، فما ينفعش تتحول بين منتج تام ووسيط. اعمل وصفة جديدة.";
