import "../copy/production";
import { useState } from "preact/hooks";
import { useAct } from "../admin/act";
import { api } from "../admin/api";
import { useQuery } from "../api/hooks";
import { t } from "../copy";
import { Button, Dialog, Field, InlineAlert, Input, Select } from "../design/components";
import { formatDateTime, formatNumber } from "../lib/format";
import { handoverFormError, handoverPayload, handoverRemaining, handoverRemainingMilli, type JobCard } from "./jobCardsCore";

export type HandoverCard = Pick<JobCard, "id" | "cardNumber" | "goodQty" | "handedQty">;
interface Wh { id: number; name: string; kind: string }
interface Row { id: number; warehouseName: string; qty: string; notes: string | null; handedAt: string; voidedAt: string | null; voidReason: string | null }
const val = (e: Event) => (e.target as HTMLInputElement).value;

/** تسليم ناتج الكارت لمخزن (سجل عهدة). المشرف (canVoid) يقدر يلغي تسليم غلط قبل إقفال الوردية. */
export function HandoverDialog({ card, canVoid, onClose, onDone }: { card: HandoverCard; canVoid: boolean; onClose: () => void; onDone: () => Promise<void> }) {
  const act = useAct();
  const whs = useQuery((signal) => api.get<Wh[]>("/job-cards/handover-warehouses", { signal }), []);
  const hist = useQuery((signal) => api.get<Row[]>(`/job-cards/${card.id}/handovers`, { signal }), [card.id]);
  const remMilli = handoverRemainingMilli(card);
  const [f, setF] = useState({ warehouseId: "", qty: handoverRemaining(card), notes: "" });
  const [voidId, setVoidId] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const list = Array.isArray(whs.data) ? whs.data : [];
  const err = handoverFormError(f, remMilli);
  const save = async () => {
    const ok = await act.run(async () => { await api.post<unknown>(`/job-cards/${card.id}/handover`, handoverPayload(f)); return true; }, t("prd.ho.saved"));
    if (ok) await onDone();
  };
  const doVoid = async () => {
    if (voidId === null) return;
    const ok = await act.run(async () => { await api.patch<unknown>(`/job-cards/handovers/${voidId}/void`, { reason: reason.trim() }); return true; }, t("prd.ho.voided"));
    if (ok) await onDone();
  };
  return (
    <Dialog open onClose={onClose} title={t("prd.ho.title", { no: card.cardNumber })} footer={<><Button variant="ghost" onClick={onClose}>{t("common.cancel")}</Button><Button loading={act.busy} disabled={err !== null || remMilli <= 0} onClick={() => void save()}>{t("prd.ho.save")}</Button></>}>
      <div class="prd-form">
        <p class="prd-muted">{t("prd.ho.hint", { rem: formatNumber(remMilli / 1000) })}</p>
        <Field label={t("prd.ho.warehouse")} required>
          <Select aria-label={t("prd.ho.warehouse")} value={f.warehouseId} options={[{ value: "", label: t("prd.ho.pick") }, ...list.map((w) => ({ value: String(w.id), label: w.name }))]} onChange={(e) => setF({ ...f, warehouseId: val(e) })} />
        </Field>
        {whs.data && list.length === 0 ? <InlineAlert tone="warn">{t("prd.ho.noWarehouses")}</InlineAlert> : null}
        <Field label={t("prd.ho.qty")} required><Input inputMode="decimal" value={f.qty} onInput={(e) => setF({ ...f, qty: val(e) })} /></Field>
        <Field label={t("prd.ho.notes")}><Input value={f.notes} onInput={(e) => setF({ ...f, notes: val(e) })} /></Field>
        {err && f.warehouseId ? <InlineAlert tone="warn">{t(`prd.ho.err.${err}` as "prd.ho.err.qty")}</InlineAlert> : null}
        <h3 class="prd-my-sec__title">{t("prd.ho.history")}</h3>
        {Array.isArray(hist.data) && hist.data.length ? (
          <ul class="prd-ho-list">
            {hist.data.map((h) => (
              <li key={h.id} class={h.voidedAt ? "prd-ho-void" : undefined}>
                <span>{h.warehouseName} | {formatNumber(Number(h.qty))} | {formatDateTime(h.handedAt)}</span>
                {h.voidedAt ? <em>{t("prd.ho.voidedTag", { reason: h.voidReason ?? "" })}</em> : canVoid ? <Button size="sm" variant="secondary" onClick={() => { setVoidId(h.id); setReason(""); }}>{t("prd.ho.void")}</Button> : null}
              </li>
            ))}
          </ul>
        ) : <p class="prd-muted">{t("prd.ho.none")}</p>}
        {voidId !== null ? (
          <div class="prd-form">
            <Field label={t("prd.ho.voidReason")} required><Input value={reason} onInput={(e) => setReason(val(e))} /></Field>
            <Button variant="secondary" loading={act.busy} disabled={reason.trim().length < 3} onClick={() => void doVoid()}>{t("prd.ho.void")}</Button>
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
