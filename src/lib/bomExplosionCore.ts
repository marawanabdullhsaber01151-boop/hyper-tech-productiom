/** @format */
// فك قائمة المواد متعددة المستويات (ADR 0067): شجرة من المنتج التام لحد الخامة الخام. دوال نقية بلا قاعدة بيانات.
// المراجع: Vollmann et al., Manufacturing Planning and Control (BOM explosion, low-level code)؛ APICS Dictionary (scrap/yield factor)؛
// Odoo/ERPNext multilevel BoM (الوسيط له وصفة مستقلة ويدخل كمكوّن)؛ IAS 2 (الوسيط جزء من تكلفة المخزون).
// الفلوس بالقروش (عدد صحيح) دايمًا؛ الكميات بـ3 خانات عشرية.

export const MAX_DEPTH_DEFAULT = 8;
export const MAX_NODES_DEFAULT = 500;
/** أقصى نسبة هالك مسموحة: 90% (فوق كده الصيغة qty/(1-s) بتنفجر وده غالبًا خطأ إدخال). */
export const MAX_SCRAP_PCT = 90;

export interface BomLine {
  id: number;
  name: string;
  inventoryItemId: number | null;
  /** الكمية الثابتة لكل دفعة (outputQty) من الوصفة. */
  qty: number;
  unit: string;
  unitCostPiasters: number;
  /** نسبة الهالك من الإجمالي المسحوب (0..90). الكمية المسحوبة = الصافي ÷ (1 − هالك). */
  scrapPct: number;
  /** كمية إضافية لكل متر من طول المنتج (سلك = 2 لكل متر مثلًا). null = مفيش اعتماد على الطول. */
  qtyPerMeter: number | null;
  /** هالك ثابت لكل تشغيلة بوحدة المكوّن (بداية الحقن/التقطيع بتخسّر كمية ثابتة مهما كان العدد). بيتضاف مرة واحدة. */
  fixedScrapQty?: number;
  /** وصفة المنتج الوسيط اللي بتنتج المكوّن ده (لو هو وسيط وله وصفة). */
  childRecipeId: number | null;
  /** المكوّن صنف وسيط (حتى لو من غير وصفة بعد). */
  isWip: boolean;
}

export interface BomRecipe {
  id: number;
  name: string;
  outputQty: number;
  lines: BomLine[];
}

export type IssueCode = "CYCLE" | "TOO_DEEP" | "TOO_MANY_NODES" | "WIP_NO_RECIPE" | "NO_COST" | "BAD_SCRAP" | "LENGTH_REQUIRED" | "UNKNOWN_RECIPE" | "BAD_OUTPUT_QTY";
export interface Issue { code: IssueCode; recipeId: number | null; lineId: number | null; name: string }

/** وحدات العدّ: مفيش نص قطعة ولا ربع مسمار، فالمسحوب بيتقرّب لأعلى لعدد صحيح (ADR 0070). غير كده الوحدة مستمرة (كجم، متر، لتر). */
export const COUNT_UNITS: ReadonlySet<string> = new Set([
  "pcs", "pc", "piece", "pieces", "unit", "units", "carton", "cartons", "bag", "bags", "box", "boxes", "set", "sets", "nos",
  "قطعة", "قطع", "عدد", "وحدة", "كرتونة", "كراتين", "كيس", "أكياس", "علبة", "علب", "طقم", "حبة", "فيشة", "مسمار", "زرار",
]);
export const isCountUnit = (unit: string | null | undefined): boolean => COUNT_UNITS.has((unit ?? "").trim().toLowerCase());
/** تقريب لأعلى لعدد صحيح مع تسامح للأخطاء العائمة (400.0000001 تفضل 400). */
export const ceilCount = (x: number): number => Math.ceil(x - 1e-6);

export type NodeKind = "product" | "wip" | "wip_no_recipe" | "raw";
export interface TreeNode {
  recipeId: number | null;
  lineId: number | null;
  name: string;
  kind: NodeKind;
  unit: string;
  depth: number;
  /** الكمية المطلوبة للمكوّن ده (شاملة الهالك). */
  qty: number;
  /** الصافي من غير هالك. */
  netQty: number;
  scrapPct: number;
  unitCostPiasters: number;
  costPiasters: number;
  /** «ليه الرقم ده؟» (R3): مكوّنات الحساب عشان الواجهة تشرحه. اختياري للعقد اللي مالهاش حساب (الجذر). */
  explain?: NeedExplain;
  children: TreeNode[];
}

export interface NeedExplain {
  /** الكمية الثابتة للمكوّن لكل دفعة (من الوصفة). */
  base: number;
  perMeter: number | null;
  lengthM: number | null;
  /** المطلوب ÷ ناتج الدفعة. */
  factor: number;
  scrapPct: number;
  fixedScrapQty: number;
  /** اتقرّب لأعلى لعدد صحيح لأن الوحدة وحدة عدّ. */
  roundedUp: boolean;
}

export interface RawTotal { inventoryItemId: number | null; name: string; unit: string; qty: number; costPiasters: number }
export interface Explosion { root: TreeNode; rawTotals: RawTotal[]; totalCostPiasters: number; nodeCount: number; issues: Issue[] }
export interface ExplodeOptions { qty: number; lengthM?: number | null; maxDepth?: number; maxNodes?: number }

export const round3 = (x: number): number => Math.round((x + Number.EPSILON) * 1000) / 1000;

/** "12.50" جنيه → 1250 قرش من غير أرقام عائمة. بيرجع null لو الشكل غلط. */
export function piastersOf(pounds: string | number | null | undefined): number | null {
  if (pounds === null || pounds === undefined || pounds === "") return 0;
  const s = String(pounds).trim();
  const m = /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0") || "0");
}

/**
 * الكمية المسحوبة لمكوّن واحد لكمية مطلوبة من الوصفة (factor = المطلوب ÷ outputQty).
 *  الصافي = (qty + لكل متر × الطول) × factor
 *  المسحوب = الصافي ÷ (1 − هالك%) + هالك ثابت لكل تشغيلة؛ ولو الوحدة وحدة عدّ بيتقرّب لأعلى لعدد صحيح (ADR 0070).
 * `unit` اختياري: من غيره مفيش تقريب (للاستخدام النقي).
 */
export function lineNeed(line: Pick<BomLine, "qty" | "qtyPerMeter" | "scrapPct"> & { unit?: string; fixedScrapQty?: number }, factor: number, lengthM: number | null | undefined): { net: number; gross: number; issues: Array<"BAD_SCRAP" | "LENGTH_REQUIRED">; explain: NeedExplain } {
  const issues: Array<"BAD_SCRAP" | "LENGTH_REQUIRED"> = [];
  let base = line.qty;
  const usesLength = line.qtyPerMeter !== null && line.qtyPerMeter !== 0;
  const lengthOk = lengthM !== null && lengthM !== undefined && lengthM > 0;
  if (usesLength) {
    if (!lengthOk) issues.push("LENGTH_REQUIRED");
    else base += (line.qtyPerMeter as number) * (lengthM as number);
  }
  let scrap = line.scrapPct;
  if (!(scrap >= 0 && scrap <= MAX_SCRAP_PCT)) { issues.push("BAD_SCRAP"); scrap = 0; }
  const fixed = line.fixedScrapQty !== undefined && line.fixedScrapQty > 0 ? line.fixedScrapQty : 0;
  const net = base * factor;
  const variableGross = scrap > 0 ? net / (1 - scrap / 100) : net;
  const rawGross = variableGross + fixed;
  const countUnit = line.unit !== undefined && isCountUnit(line.unit);
  const gross = countUnit ? ceilCount(rawGross) : round3(rawGross);
  const roundedUp = countUnit && gross !== round3(rawGross);
  return {
    net: round3(net), gross, issues,
    explain: { base: line.qty, perMeter: usesLength ? (line.qtyPerMeter as number) : null, lengthM: usesLength && lengthOk ? (lengthM as number) : null, factor: round3(factor), scrapPct: scrap, fixedScrapQty: fixed, roundedUp },
  };
}

export function explodeBom(recipes: ReadonlyMap<number, BomRecipe>, rootRecipeId: number, opts: ExplodeOptions): Explosion {
  const maxDepth = opts.maxDepth ?? MAX_DEPTH_DEFAULT;
  const maxNodes = opts.maxNodes ?? MAX_NODES_DEFAULT;
  const issues: Issue[] = [];
  const raw = new Map<string, RawTotal>();
  let nodeCount = 0;
  const seen = new Set<string>();
  const push = (i: Issue) => { const k = `${i.code}|${i.recipeId}|${i.lineId}`; if (!seen.has(k)) { seen.add(k); issues.push(i); } };

  const rootRecipe = recipes.get(rootRecipeId);
  if (!rootRecipe) {
    push({ code: "UNKNOWN_RECIPE", recipeId: rootRecipeId, lineId: null, name: "" });
    const empty: TreeNode = { recipeId: rootRecipeId, lineId: null, name: "", kind: "product", unit: "", depth: 0, qty: opts.qty, netQty: opts.qty, scrapPct: 0, unitCostPiasters: 0, costPiasters: 0, children: [] };
    return { root: empty, rawTotals: [], totalCostPiasters: 0, nodeCount: 1, issues };
  }

  const build = (recipe: BomRecipe, needed: number, depth: number, path: number[], head: TreeNode): void => {
    if (!(recipe.outputQty > 0)) { push({ code: "BAD_OUTPUT_QTY", recipeId: recipe.id, lineId: null, name: recipe.name }); return; }
    const factor = needed / recipe.outputQty;
    for (const line of recipe.lines) {
      if (nodeCount >= maxNodes) { push({ code: "TOO_MANY_NODES", recipeId: recipe.id, lineId: line.id, name: line.name }); return; }
      const need = lineNeed(line, factor, opts.lengthM); // line فيه unit وfixedScrapQty
      for (const code of need.issues) push({ code, recipeId: recipe.id, lineId: line.id, name: line.name });
      nodeCount++;
      const node: TreeNode = {
        recipeId: line.childRecipeId, lineId: line.id, name: line.name, kind: line.isWip ? "wip_no_recipe" : "raw", unit: line.unit, depth,
        qty: need.gross, netQty: need.net, scrapPct: line.scrapPct > 0 && line.scrapPct <= MAX_SCRAP_PCT ? line.scrapPct : 0,
        unitCostPiasters: line.unitCostPiasters, costPiasters: 0, explain: need.explain, children: [],
      };
      head.children.push(node);
      const child = line.childRecipeId !== null ? recipes.get(line.childRecipeId) : undefined;
      if (line.isWip && line.childRecipeId !== null && !child) push({ code: "UNKNOWN_RECIPE", recipeId: line.childRecipeId, lineId: line.id, name: line.name });
      if (child) {
        if (path.includes(child.id)) { push({ code: "CYCLE", recipeId: child.id, lineId: line.id, name: line.name }); node.kind = "wip"; continue; }
        if (depth >= maxDepth) { push({ code: "TOO_DEEP", recipeId: child.id, lineId: line.id, name: line.name }); node.kind = "wip"; continue; }
        node.kind = "wip";
        build(child, need.gross, depth + 1, [...path, child.id], node);
        node.costPiasters = node.children.reduce((s, c) => s + c.costPiasters, 0);
        node.unitCostPiasters = need.gross > 0 ? Math.round(node.costPiasters / need.gross) : 0;
        continue;
      }
      if (line.isWip) push({ code: "WIP_NO_RECIPE", recipeId: recipe.id, lineId: line.id, name: line.name });
      if (line.unitCostPiasters <= 0) push({ code: "NO_COST", recipeId: recipe.id, lineId: line.id, name: line.name });
      node.costPiasters = Math.round(need.gross * line.unitCostPiasters);
      const k = `${line.inventoryItemId ?? `n:${line.name}`}|${line.unit}`;
      const cur = raw.get(k);
      if (cur) { cur.qty = round3(cur.qty + need.gross); cur.costPiasters += node.costPiasters; }
      else raw.set(k, { inventoryItemId: line.inventoryItemId, name: line.name, unit: line.unit, qty: need.gross, costPiasters: node.costPiasters });
    }
  };

  const root: TreeNode = { recipeId: rootRecipe.id, lineId: null, name: rootRecipe.name, kind: "product", unit: "", depth: 0, qty: opts.qty, netQty: opts.qty, scrapPct: 0, unitCostPiasters: 0, costPiasters: 0, children: [] };
  nodeCount = 1;
  build(rootRecipe, opts.qty, 1, [rootRecipe.id], root);
  root.costPiasters = root.children.reduce((s, c) => s + c.costPiasters, 0);
  root.unitCostPiasters = opts.qty > 0 ? Math.round(root.costPiasters / opts.qty) : 0;
  return { root, rawTotals: [...raw.values()], totalCostPiasters: root.costPiasters, nodeCount, issues };
}

/** رسم الاعتماد: وصفة ← الوصفات اللي بتستهلكها كمكوّن وسيط. */
export type RecipeGraph = ReadonlyMap<number, ReadonlyArray<number>>;

/** أول دورة في الرسم (مصفوفة معرّفات الوصفات بالترتيب) أو null. DFS بثلاث ألوان. */
export function findCycle(graph: RecipeGraph): number[] | null {
  const color = new Map<number, 0 | 1 | 2>();
  const stack: number[] = [];
  const visit = (n: number): number[] | null => {
    color.set(n, 1);
    stack.push(n);
    for (const m of graph.get(n) ?? []) {
      const c = color.get(m) ?? 0;
      if (c === 1) return [...stack.slice(stack.indexOf(m)), m];
      if (c === 0) { const r = visit(m); if (r) return r; }
    }
    stack.pop();
    color.set(n, 2);
    return null;
  };
  for (const n of graph.keys()) if ((color.get(n) ?? 0) === 0) { const r = visit(n); if (r) return r; }
  return null;
}

/** لو الوصفة `from` بقت تستهلك الوصفات `to`، هل ده بيعمل دورة؟ بيرجع الدورة أو null. */
export function cycleIfLinked(graph: RecipeGraph, from: number, to: ReadonlyArray<number>): number[] | null {
  const g = new Map<number, number[]>();
  for (const [k, v] of graph) g.set(k, [...v]);
  g.set(from, [...new Set([...(g.get(from) ?? []), ...to])]);
  return findCycle(g);
}

/** عمق الشجرة (عدد المستويات) من وصفة، أو Infinity لو فيه دورة. */
export function treeDepth(graph: RecipeGraph, root: number): number {
  const memo = new Map<number, number>();
  const going = new Set<number>();
  const d = (n: number): number => {
    if (going.has(n)) return Infinity;
    const m = memo.get(n);
    if (m !== undefined) return m;
    going.add(n);
    let best = 1;
    for (const c of graph.get(n) ?? []) best = Math.max(best, 1 + d(c));
    going.delete(n);
    memo.set(n, best);
    return best;
  };
  return d(root);
}

export const LENGTH_REQUIRED_MESSAGE =
  "الوصفة دي فيها مكوّنات بتتحسب بالمتر (زي السلك) — لازم تحدد طول المنتج في الأمر";

/** هل في الوصفة مكوّن بيعتمد على الطول؟ (qty_per_meter > 0) */
export function recipeNeedsLength(
  items: ReadonlyArray<{ qtyPerMeter: string | number | null }>,
): boolean {
  return items.some((i) => i.qtyPerMeter !== null && Number(i.qtyPerMeter) > 0);
}


/** أدوار تشوف التكلفة (الشجرة وتكلفة الأمر المجمّدة). الباقي بيشوف الكميات من غير فلوس. */
export const BOM_COST_ROLES: readonly string[] = ["chairman", "executive_manager", "production_manager", "production_controller", "purchasing_manager"];

/** مشاكل بتخلّي التكلفة غير موثوقة (شجرة مقطوعة أو ناقصة). NO_COST/WIP_NO_RECIPE ملاحظات بتفضل في اللقطة والرقم بيتجمّد. */
export const COST_BLOCKING_ISSUES: ReadonlySet<IssueCode> = new Set<IssueCode>(["UNKNOWN_RECIPE", "CYCLE", "LENGTH_REQUIRED", "TOO_DEEP", "TOO_MANY_NODES", "BAD_OUTPUT_QTY", "BAD_SCRAP"]);

export interface FrozenExplosion {
  qty: number;
  lengthM: number | null;
  rawTotals: Array<{ inventoryItemId: number | null; name: string; unit: string; qty: number }>;
  issues: Array<{ code: IssueCode; name: string }>;
  frozenAt: string;
}

/** لقطة تفكيك الأمر: كميات الخامات الخام بالطول والهالك وقت الإنشاء، من غير أي سعر (التكلفة في عمود منفصل بصلاحية). */
export function freezeExplosion(e: Explosion, qty: number, lengthM: number | null, now: Date): { snapshot: FrozenExplosion; costPiasters: number | null } {
  // أي مشكلة بتخلّي الشجرة ناقصة أو مقطوعة = تكلفة غير متاحة (null)، مش رقم ناقص متجمّد كأنه صح (ADR 0070)
  const hasIssue = e.issues.some((i) => COST_BLOCKING_ISSUES.has(i.code));
  return {
    snapshot: {
      qty,
      lengthM,
      rawTotals: e.rawTotals.map((r) => ({ inventoryItemId: r.inventoryItemId, name: r.name, unit: r.unit, qty: r.qty })),
      issues: e.issues.map((i) => ({ code: i.code, name: i.name })),
      frozenAt: now.toISOString(),
    },
    // تكلفة ناقصة (خامة من غير سعر) تفضل رقم، والملاحظة NO_COST في issues بتوضح؛ لو التفكيك نفسه باظ مفيش رقم.
    costPiasters: hasIssue ? null : e.totalCostPiasters,
  };
}
