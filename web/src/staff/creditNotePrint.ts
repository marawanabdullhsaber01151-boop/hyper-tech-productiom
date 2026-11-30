import "../copy/salesReturns";
import { t } from "../copy";
import { formatDate, formatMoney, formatNumber } from "../lib/format";
import type { CreditNote } from "./salesReturnsCore";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

/** HTML إشعار الدائن للطباعة: من بيانات الإشعار المختومة نفسها (مش من حالة المرتجع الحالية). */
export function creditNoteHtml(n: CreditNote): string {
  const rows = n.lines
    .map((l) => `<tr><td>${esc(l.description)}</td><td class="n">${esc(formatNumber(Number(l.qty)))}</td><td class="n">${esc(formatMoney(Number(l.unitPrice)))}</td><td class="n">${esc(formatMoney(Number(l.total)))}</td></tr>`)
    .join("");
  const vat = Number(n.taxAmount) > 0 ? `<div class="vat">${esc(t("cn.p.vat", { r: Number(n.taxRate) }))}: ${esc(formatMoney(Number(n.taxAmount)))}</div>` : "";
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${esc(n.creditNoteNumber)}</title>
<style>
body{font-family:Tahoma,Arial,sans-serif;margin:32px;color:#111}
h1{font-size:22px;margin:0 0 4px}
.meta{display:grid;grid-template-columns:1fr 1fr;gap:6px 24px;margin:16px 0;font-size:14px}
table{width:100%;border-collapse:collapse;margin-top:12px;font-size:14px}
th,td{border:1px solid #bbb;padding:8px;text-align:start}
th{background:#f2f2f2}
.n{text-align:end;font-variant-numeric:tabular-nums}
.sum{margin-top:12px;text-align:end;font-size:18px;font-weight:bold}
.vat{text-align:end;font-size:13px;color:#444;margin-top:4px}
.seal{margin-top:28px;border-top:1px solid #ccc;padding-top:12px;font-size:12px;color:#444}
.foot{margin-top:20px;text-align:center;color:#555;font-size:12px}
@media print{body{margin:12mm}}
</style></head><body>
<h1>${esc(t("cn.p.company"))} — ${esc(t("cn.p.title"))}</h1>
<div class="meta">
<div>${esc(t("cn.p.number"))}: <b>${esc(n.creditNoteNumber)}</b></div>
<div>${esc(t("cn.p.date"))}: ${esc(formatDate(n.issueDate))}</div>
<div>${esc(t("cn.p.to"))}: ${esc(n.customerName)}</div>
<div>${esc(t("cn.p.order"))}: ${esc(n.orderNumber)}</div>
<div>${esc(t("cn.p.invoice"))}: ${esc(n.invoiceNumber)}</div>
</div>
<table><thead><tr><th>${esc(t("cn.p.desc"))}</th><th>${esc(t("cn.p.qty"))}</th><th>${esc(t("cn.p.price"))}</th><th>${esc(t("cn.p.total"))}</th></tr></thead><tbody>${rows}</tbody></table>
<div class="sum">${esc(t("cn.p.sum"))}: ${esc(formatMoney(Number(n.total)))}</div>
${vat}
<div class="seal">${esc(t("cn.p.seal"))}: <span dir="ltr">${esc(n.seal.slice(0, 20))}</span></div>
<div class="foot">${esc(t("cn.p.note"))}</div>
</body></html>`;
}

/** بيفتح نافذة الطباعة. false لو المتصفح منعها. */
export function printCreditNote(n: CreditNote): boolean {
  const w = window.open("", "_blank");
  if (!w) return false;
  w.document.open();
  w.document.write(creditNoteHtml(n));
  w.document.close();
  w.focus();
  setTimeout(() => w.print(), 250);
  return true;
}
