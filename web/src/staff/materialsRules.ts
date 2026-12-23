/** قواعد قرار المخزن على خامات أمر الإنتاج. بدون واجهة، عشان تتختبر لوحدها. السيرفر هو الحَكَم الفعلي (src/lib/warehouseDecisionCore.ts). */

/** نفس MATERIALS_DECIDE_ROLES في السيرفر. */
export const MATERIALS_DECIDE_ROLES = ["warehouse_manager", "storekeeper", "operations_manager", "executive_manager", "chairman"] as const;
/** أدوار المخزن بتجهّز وتسلّم لمدير التشغيل، والباقي بيخصم من المخزن مباشرة (نفس الفرع في السيرفر). */
export const PREPARE_ONLY_ROLES = ["warehouse_manager", "storekeeper"] as const;

export interface CheckedMaterial {
  inventoryItemId: number;
  materialName: string;
  requestedQty: string;
  availableQty: string;
  unit: string;
  sufficient: boolean;
  /** ADR 0075: كمية ووحدة السطر في الوصفة (لو بوحدة غير وحدة المخزون)، وعلامة إن مفيش تحويل. اختياري لتوافق السيرفر القديم. */
  lineQty?: string;
  lineUnit?: string;
  unitUnresolved?: boolean;
  /** W3: مخازن الخامات اللي فيها رصيد (في نطاق المستخدم) والمقترح. اختياري لتوافق السيرفر القديم. */
  warehouses?: SourceOption[];
  suggestedWarehouseId?: number | null;
  /** W7-3: لو الخامة منتج وسيط: وصفته الفعّالة (null = مفيش وصفة). غايب/null لو مش وسيط. */
  wip?: WipInfo | null;
}
/** ADR 0072: أوامر وسيط مفتوحة لنفس الأمر + النقص الصافي (بعد خصمها) اللي لسه محتاج أمر. الحقول الرقمية غايبة من سيرفر قديم. */
export interface WipInfo {
  recipeId: number | null;
  recipeName: string | null;
  openOrders?: Array<{ id: number; orderNumber: string; qty: string; status: string }>;
  shortage?: number;
  scheduled?: number;
  toOrder?: number;
}
export interface SourceOption { warehouseId: number; name: string; isDefault: boolean; qty: string }
export type MaterialsMode = "approve" | "partial" | "reject";
export type MaterialsError = "reason" | "shortage" | "qtyBad" | "qtyOverReq" | "qtyOverAvail" | "allZero" | "noSource" | "sourceShort" | null;

const QTY_RE = /^\d+(\.\d{1,4})?$/;

/** الكمية المقترحة تلقائيًا: الأقل بين المطلوب والمتاح (بثلاث خانات عشرية). */
export const defaultQty = (m: CheckedMaterial) => Math.min(Number(m.requestedQty), Number(m.availableQty)).toFixed(3);

export const shortageOf = (m: CheckedMaterial) => Math.max(0, Number(m.requestedQty) - Number(m.availableQty));
export const shortMaterials = (list: CheckedMaterial[]) => list.filter((m) => !m.sufficient);

/** القرار الافتراضي: اعتماد كامل لو كل شيء متوفر، وإلا جزئي. */
export const defaultMode = (list: CheckedMaterial[]): MaterialsMode => (shortMaterials(list).length ? "partial" : "approve");

/** المخزن المختار لكل خامة: اختيار المستخدم، وإلا المقترح من السيرفر. */
export const chosenSource = (m: CheckedMaterial, chosen: Record<number, number | undefined>): number | null => chosen[m.inventoryItemId] ?? m.suggestedWarehouseId ?? null;

/** مخزن المصدر لكل خامة كميتها > 0 (للاعتماد الكامل المطلوب كله، وللجزئي المعتمد). */
export function sourcesOf(mode: MaterialsMode, list: CheckedMaterial[], qtys: Record<number, string>, chosen: Record<number, number | undefined>): Record<number, number> {
  const out: Record<number, number> = {};
  if (mode === "reject") return out;
  for (const m of list) {
    const need = mode === "partial" ? Number(qtys[m.inventoryItemId] ?? "0") : Number(m.requestedQty);
    const w = chosenSource(m, chosen);
    if (need > 0 && w !== null) out[m.inventoryItemId] = w;
  }
  return out;
}

/** مشكلة مخزن المصدر: أدوار التجهيز لازم تحدد مخزن لكل خامة والرصيد فيه يكفي. */
export function sourceError(input: { mode: MaterialsMode; list: CheckedMaterial[]; qtys: Record<number, string>; chosen: Record<number, number | undefined>; prepareOnly: boolean }): { code: "noSource" | "sourceShort" | null; names: string[] } {
  if (input.mode === "reject" || !input.list.some((m) => m.warehouses)) return { code: null, names: [] };
  for (const m of input.list) {
    const need = input.mode === "partial" ? Number(input.qtys[m.inventoryItemId] ?? "0") : Number(m.requestedQty);
    if (!(need > 0)) continue;
    const w = chosenSource(m, input.chosen);
    if (w === null) { if (input.prepareOnly) return { code: "noSource", names: [m.materialName] }; continue; }
    const opt = m.warehouses?.find((x) => x.warehouseId === w);
    if (!opt || Number(opt.qty) < need) return { code: "sourceShort", names: [m.materialName] };
  }
  return { code: null, names: [] };
}

/** أول خطأ يمنع الإرسال (نفس ترتيب قواعد السيرفر). `badName` بيرجع اسم المادة صاحبة الخطأ. */
export function materialsError(input: { mode: MaterialsMode; comment: string; list: CheckedMaterial[]; qtys: Record<number, string> }): { code: MaterialsError; names: string[] } {
  const { mode, comment, list, qtys } = input;
  if (mode === "reject") return comment.trim().length < 3 ? { code: "reason", names: [] } : { code: null, names: [] };
  if (mode === "approve") {
    const short = shortMaterials(list);
    return short.length ? { code: "shortage", names: short.map((m) => m.materialName) } : { code: null, names: [] };
  }
  let anyPositive = false;
  for (const m of list) {
    const q = (qtys[m.inventoryItemId] ?? "").trim();
    if (!QTY_RE.test(q)) return { code: "qtyBad", names: [m.materialName] };
    const n = Number(q);
    if (n > Number(m.requestedQty)) return { code: "qtyOverReq", names: [m.materialName] };
    if (n > Number(m.availableQty)) return { code: "qtyOverAvail", names: [m.materialName] };
    if (n > 0) anyPositive = true;
  }
  return anyPositive || list.length === 0 ? { code: null, names: [] } : { code: "allZero", names: [] };
}

/** جسم الطلب للسيرفر. الاعتماد الكامل مفيهوش كميات (السيرفر بياخد المطلوب كله). */
export function decisionBody(input: { mode: MaterialsMode; comment: string; list: CheckedMaterial[]; qtys: Record<number, string>; sources?: Record<number, number> }) {
  const comment = input.comment.trim() || undefined;
  const picked = Object.entries(input.sources ?? {}).map(([id, warehouseId]) => ({ inventoryItemId: Number(id), warehouseId }));
  const sources = picked.length ? picked : undefined;
  if (input.mode === "partial") {
    return { action: "partial" as const, comment, materialDecisions: input.list.map((m) => ({ materialName: m.materialName, inventoryItemId: m.inventoryItemId, approvedQty: (input.qtys[m.inventoryItemId] ?? "0").trim(), unit: m.unit })), ...(sources ? { sources } : {}) };
  }
  return { action: input.mode, comment, ...(sources && input.mode === "approve" ? { sources } : {}) };
}

/** الكمية المقترحة لأمر إنتاج الوسيط: النقص الصافي بعد أوامر الوسيط المفتوحة (من السيرفر)، ولسيرفر قديم النقص نفسه. بأقصى 3 خانات عشرية. */
export const wipOrderQty = (m: CheckedMaterial): string => String(Number((m.wip?.toOrder ?? shortageOf(m)).toFixed(3)));

/** نقص خامة وسيطة: زرار الاقتراح بيظهر بس لو فيه نقص لسه ماتطلبش والخامة وسيط. وصفتها null يعني مفيش وصفة فنقول كده. */
export const wipShortage = (m: CheckedMaterial): { recipeId: number | null; qty: string } | null =>
  !m.sufficient && m.wip && shortageOf(m) > 0 && Number(wipOrderQty(m)) > 0 ? { recipeId: m.wip.recipeId, qty: wipOrderQty(m) } : null;

/** النقص كله مغطّى بأوامر وسيط مفتوحة (مفيش حاجة تتطلب تاني، بس لازم تستنى). */
export const wipCovered = (m: CheckedMaterial): boolean => !m.sufficient && !!m.wip && shortageOf(m) > 0 && (m.wip.openOrders?.length ?? 0) > 0 && Number(wipOrderQty(m)) === 0;
