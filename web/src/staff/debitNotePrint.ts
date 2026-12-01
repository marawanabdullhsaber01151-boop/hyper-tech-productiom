import "../copy/supplierReturns";
import { t } from "../copy";
import { formatDate, formatMoney, formatNumber } from "../lib/format";
import type { DebitNote } from "./supplierReturnsCore";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

/** HTML إشعار المدين للطباعة: من بيانات الإشعار الثابتة نفسها (مش من حالة المرتجع الحالية). */
export function debitNoteHtml(n: DebitNote): string {
  const rows = n.lines
    .map((l) => `<tr><td>${esc(l.description)}</td><td class="n">${esc(formatNumber(Number(l.qty)))}</td><td class="n">${esc(formatMoney(Number(l.unitPrice)))}</td><td class="n">${esc(formatMoney(Number(l.total)))}</td></tr>`)
    .join("");
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${esc(n.debitNoteNumber)}</title>
<style>
body{font-family:Tahoma,Arial,sans-serif;margin:32px;color:#111}
h1{font-size:22px;margin:0 0 4px}
.meta{display:grid;grid-template-columns:1fr 1fr;gap:6px 24px;margin:16px 0;font-size:14px}
table{width:100%;border-collapse:collapse;margin-top:12px;font-size:14px}
th,td{border:1px solid #bbb;padding:8px;text-align:start}
th{background:#f2f2f2}
.n{text-align:end;font-variant-numeric:tabular-nums}
.sum{margin-top:12px;text-align:end;font-size:18px;font-weight:bold}
.foot{margin-top:24px;text-align:center;color:#555;font-size:12px}
@media print{body{margin:12mm}}
</style></head><body>
<h1>${esc(t("dn.p.company"))} — ${esc(t("dn.p.title"))}</h1>
<div class="meta">
<div>${esc(t("dn.p.number"))}: <b>${esc(n.debitNoteNumber)}</b></div>
<div>${esc(t("dn.p.date"))}: ${esc(formatDate(n.issueDate))}</div>
<div>${esc(t("dn.p.to"))}: ${esc(n.supplierName ?? "-")}</div>
<div>${esc(t("dn.p.po"))}: ${esc(n.poNumber)}</div>
<div>${esc(t("dn.p.issuedBy"))}: ${esc(n.issuedByName ?? "-")}</div>
</div>
<table><thead><tr><th>${esc(t("dn.p.desc"))}</th><th>${esc(t("dn.p.qty"))}</th><th>${esc(t("dn.p.price"))}</th><th>${esc(t("dn.p.total"))}</th></tr></thead><tbody>${rows}</tbody></table>
<div class="sum">${esc(t("dn.p.sum"))}: ${esc(formatMoney(Number(n.total)))}</div>
<div class="foot">${esc(t("dn.p.note"))}</div>
</body></html>`;
}

/** بيفتح نافذة الطباعة. false لو المتصفح منعها. */
export function printDebitNote(n: DebitNote): boolean {
  const w = window.open("", "_blank");
  if (!w) return false;
  w.document.open();
  w.document.write(debitNoteHtml(n));
  w.document.close();
  w.focus();
  setTimeout(() => w.print(), 250);
  return true;
}
