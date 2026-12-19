/** @format */
// شجرة قائمة المواد (ADR 0067): أنواع الرد من السيرفر وبناء الاستعلام. من غير React علشان يتختبر بسهولة.
import "../copy/engineering";
import type { CopyKey } from "../copy";
import { normalizeNumber } from "./recipesCore";

export type TreeKind = "product" | "wip" | "wip_no_recipe" | "raw";
export interface TreeNodeDto {
  recipeId: number | null; lineId: number | null; name: string; kind: TreeKind; unit: string; depth: number;
  qty: number; netQty: number; scrapPct: number; unitCostPiasters: number; costPiasters: number; explain?: ExplainDto; children: TreeNodeDto[];
}
/** «ليه الرقم ده؟» (R3): مكوّنات الحساب من السيرفر. */
export interface ExplainDto { base: number; perMeter: number | null; lengthM: number | null; factor: number; scrapPct: number; fixedScrapQty: number; roundedUp: boolean }

export interface WhyPart { key: CopyKey; params: Record<string, string | number> }
/** أجزاء الشرح بالترتيب: الثابت (+ لكل متر × الطول) ← × المعامل ← ÷ (1 − هالك) ← + هالك ثابت ← تقريب. الأرقام بتتنسّق في الواجهة. */
export function explainParts(x: ExplainDto): WhyPart[] {
  const parts: WhyPart[] = [];
  if (x.perMeter !== null && x.lengthM !== null) parts.push({ key: "bom.why.baseMeter", params: { n: x.base, m: x.perMeter, l: x.lengthM } });
  else parts.push({ key: "bom.why.base", params: { n: x.base } });
  parts.push({ key: "bom.why.factor", params: { f: x.factor } });
  if (x.scrapPct > 0) parts.push({ key: "bom.why.scrap", params: { p: x.scrapPct } });
  if (x.fixedScrapQty > 0) parts.push({ key: "bom.why.fixed", params: { n: x.fixedScrapQty } });
  if (x.roundedUp) parts.push({ key: "bom.why.ceil", params: {} });
  return parts;
}
export type IssueCode = "CYCLE" | "TOO_DEEP" | "TOO_MANY_NODES" | "WIP_NO_RECIPE" | "NO_COST" | "BAD_SCRAP" | "LENGTH_REQUIRED" | "UNKNOWN_RECIPE" | "BAD_OUTPUT_QTY";
export interface IssueDto { code: IssueCode; recipeId: number | null; lineId: number | null; name: string }
export interface RawTotalDto { inventoryItemId: number | null; name: string; unit: string; qty: number; costPiasters: number }
export interface ExplosionDto {
  recipeId: number; qty: number; lengthM: number | null; costVisible: boolean; root: TreeNodeDto;
  rawTotals: RawTotalDto[]; totalCostPiasters: number; nodeCount: number; issues: IssueDto[];
}

export const ISSUE_COPY: Record<IssueCode, CopyKey> = {
  CYCLE: "bom.issue.CYCLE", TOO_DEEP: "bom.issue.TOO_DEEP", TOO_MANY_NODES: "bom.issue.TOO_MANY_NODES", WIP_NO_RECIPE: "bom.issue.WIP_NO_RECIPE",
  NO_COST: "bom.issue.NO_COST", BAD_SCRAP: "bom.issue.BAD_SCRAP", LENGTH_REQUIRED: "bom.issue.LENGTH_REQUIRED", UNKNOWN_RECIPE: "bom.issue.UNKNOWN_RECIPE", BAD_OUTPUT_QTY: "bom.issue.BAD_OUTPUT_QTY",
};

/** مشاكل بتخلي التكلفة أو الكميات ناقصة/غلط (أحمر)، والباقي تنبيه. */
export const BLOCKING_ISSUES: ReadonlySet<IssueCode> = new Set(["CYCLE", "UNKNOWN_RECIPE", "BAD_OUTPUT_QTY", "TOO_MANY_NODES", "TOO_DEEP", "LENGTH_REQUIRED", "BAD_SCRAP"]);

export type QueryError = "qty" | "length" | null;
const isQty = (s: string) => /^\d{1,9}(\.\d{1,3})?$/.test(s) && Number(s) > 0;
const isLen = (s: string) => /^\d{1,4}(\.\d{1,3})?$/.test(s) && Number(s) > 0;

export function explosionError(qty: string, length: string): QueryError {
  const q = normalizeNumber(qty);
  const l = normalizeNumber(length);
  if (q && !isQty(q)) return "qty";
  if (l && !isLen(l)) return "length";
  return null;
}

export function explosionPath(recipeId: number, qty: string, length: string): string {
  const p = new URLSearchParams();
  const q = normalizeNumber(qty);
  const l = normalizeNumber(length);
  if (q) p.set("qty", q);
  if (l) p.set("length", l);
  const s = p.toString();
  return `/bom/${recipeId}/explosion${s ? `?${s}` : ""}`;
}

export function countKinds(root: TreeNodeDto): { raw: number; wip: number } {
  let raw = 0;
  let wip = 0;
  const walk = (n: TreeNodeDto) => { for (const c of n.children) { if (c.kind === "raw") raw++; else wip++; walk(c); } };
  walk(root);
  return { raw, wip };
}

export const hasBlocking = (issues: readonly IssueDto[]) => issues.some((i) => BLOCKING_ISSUES.has(i.code));
