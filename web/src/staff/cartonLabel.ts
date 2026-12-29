import "../copy/production";
import { t } from "../copy";
import { formatNumber } from "../lib/format";
import { qrSvg } from "../lib/qr";
import type { Carton } from "./cartonCore";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

/** استيكر كرتونة 100×150مم لكل صفحة: الكمية كبيرة، الأمر والمنتج والطول، والـQR (كود.توقيع). */
export function labelsHtml(cartons: readonly Carton[], qrs: readonly string[]): string {
  const pages = cartons
    .map((c, i) => `<section class="s"><div class="top">${esc(c.orderNumber)}</div><div class="p">${esc(c.productName)}</div>${c.lengthM ? `<div class="l">${esc(t("prd.ct.length"))}: ${esc(formatNumber(Number(c.lengthM)))} ${esc(t("prd.ct.m"))}</div>` : ""}<div class="q"><b>${esc(formatNumber(Number(c.qty)))}</b> ${esc(t("prd.ct.pieces"))}</div><div class="qr">${qrs[i] ?? ""}</div><div class="c" dir="ltr">${esc(c.cartonCode)}</div></section>`)
    .join("");
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${esc(t("prd.ct.labelTitle"))}</title>
<style>
@page{size:100mm 150mm;margin:0}
body{margin:0;font-family:Tahoma,Arial,sans-serif;color:#000}
.s{width:100mm;height:150mm;box-sizing:border-box;padding:6mm;display:flex;flex-direction:column;align-items:center;justify-content:space-between;text-align:center;page-break-after:always}
.top{font-size:14px;color:#333}.p{font-size:20px;font-weight:700}.l{font-size:16px}.q{font-size:20px}.q b{font-size:44px}
.qr svg{width:58mm;height:58mm}.c{font-size:16px;letter-spacing:1px}
</style></head><body>${pages}</body></html>`;
}

/** بيفتح نافذة الطباعة. false لو المتصفح منعها. */
export async function printLabels(cartons: readonly Carton[]): Promise<boolean> {
  const w = window.open("", "_blank");
  if (!w) return false;
  const qrs = await Promise.all(cartons.map((c) => qrSvg(c.payload ?? c.cartonCode, { size: 220 })));
  w.document.open();
  w.document.write(labelsHtml(cartons, qrs));
  w.document.close();
  w.focus();
  setTimeout(() => w.print(), 300);
  return true;
}
