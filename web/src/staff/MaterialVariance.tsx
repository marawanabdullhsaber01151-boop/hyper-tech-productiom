import "../copy/production";
import { api } from "../admin/api";
import { useQuery } from "../api/hooks";
import { t, type CopyKey } from "../copy";
import { InlineAlert, StatusPill } from "../design/components";
import { formatNumber } from "../lib/format";
import { VAR_TONE, hasAttention, pctLabel, type VarRow } from "./materialVarianceCore";

interface Resp { rows: VarRow[]; tolerancePct: number; canSeeCost: boolean }

export function MaterialVariance({ orderId }: { orderId: number }) {
  const q = useQuery((signal) => api.get<Resp>(`/production-workflow/${orderId}/material-variance`, { signal }), [orderId]);
  if (q.error) return null; // الدور مالوش صلاحية العرض: القسم مخفي
  const rows = Array.isArray(q.data?.rows) ? q.data!.rows : [];
  if (!q.data || rows.length === 0) return null;
  const cost = q.data.canSeeCost;
  return (
    <section class="prd-var" aria-label={t("prd.var.title")}>
      <h4>{t("prd.var.title")}</h4>
      <p class="prd-muted">{t("prd.var.hint", { pct: String(q.data.tolerancePct) })}</p>
      {hasAttention(rows) ? <InlineAlert tone="warn">{t("prd.var.attention")}</InlineAlert> : null}
      <div class="prd-var-wrap">
      <table class="prd-var-table">
        <thead>
          <tr>
            <th>{t("prd.var.h.item")}</th><th>{t("prd.var.h.req")}</th><th>{t("prd.var.h.net")}</th><th>{t("prd.var.h.diff")}</th>
            {cost ? <th>{t("prd.var.h.cost")}</th> : null}<th>{t("prd.var.h.status")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.inventoryItemId}>
              <td>{r.materialName}</td>
              <td>{formatNumber(Number(r.requestedQty))} {r.unit}</td>
              <td>{formatNumber(Number(r.netQty))} {r.unit}{Number(r.pendingQty) > 0 ? <small> {t("prd.var.pending", { qty: formatNumber(Number(r.pendingQty)) })}</small> : null}</td>
              <td dir="ltr">{formatNumber(Number(r.varianceQty))}{r.variancePctX100 !== null ? ` (${pctLabel(r.variancePctX100)}%)` : ""}</td>
              {cost ? <td dir="ltr">{r.costVariance === null ? "—" : formatNumber(Number(r.costVariance))}</td> : null}
              <td><StatusPill tone={VAR_TONE[r.status]}>{t(`prd.var.s.${r.status}` as CopyKey)}</StatusPill></td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
    </section>
  );
}
