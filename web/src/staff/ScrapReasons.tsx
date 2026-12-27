import "../copy/production";
import { useState } from "preact/hooks";
import { useAct } from "../admin/act";
import { api } from "../admin/api";
import { useQuery } from "../api/hooks";
import { t, type CopyKey } from "../copy";
import { Button, Dialog, EmptyState, Field, InlineAlert, Input, Select, StatusPill } from "../design/components";
import { formatNumber } from "../lib/format";
import { barWidth, pct100, reasonFormError, reasonOptions, type ParetoRow, type ScrapReason } from "./scrapCore";

const val = (e: Event) => (e.target as HTMLInputElement).value;

/** العامل بحسابه ما عندوش صلاحية عرض الإنتاج، فبيقرا من مسار كروت التشغيل (نفس القايمة، الفعّال بس). */
export const JOB_CARD_SCRAP_REASONS_URL = "/job-cards/scrap-reasons";

export function useScrapReasons(url = "/production-execution/scrap-reasons") {
  const q = useQuery((signal) => api.get<ScrapReason[]>(url, { signal }), [url]);
  return { ...q, list: Array.isArray(q.data) ? q.data : [] };
}

/** قايمة اختيار سبب الهالك (المفعّل بس). */
export function ScrapReasonSelect({ value, onChange, list }: { value: string; onChange: (v: string) => void; list: readonly ScrapReason[] }) {
  return (
    <Field label={t("prd.scrap.reason")} required hint={t("prd.scrap.reasonHint")}>
      <Select aria-label={t("prd.scrap.reason")} value={value} options={[{ value: "", label: t("prd.scrap.pick") }, ...reasonOptions(list, value)]} onChange={(e) => onChange(val(e))} />
    </Field>
  );
}

interface Pareto { rows: ParetoRow[]; totalQty: string }

/** باريتو الهالك حسب السبب (آخر 30 يوم افتراضيًا، أو أمر بعينه). */
export function ScrapPareto({ orderId, canManage }: { orderId?: string; canManage: boolean }) {
  const [days, setDays] = useState("30");
  const [manage, setManage] = useState(false);
  const from = days === "all" ? "" : new Date(Date.now() - Number(days) * 86400000 + 2 * 3600000).toISOString().slice(0, 10);
  const qs = new URLSearchParams({ ...(from ? { from } : {}), ...(orderId ? { orderId } : {}) }).toString();
  const q = useQuery((signal) => api.get<Pareto>(`/production-execution/scrap-pareto${qs ? `?${qs}` : ""}`, { signal }), [qs]);
  const rows = Array.isArray(q.data?.rows) ? q.data!.rows : [];
  return (
    <section class="prd-pareto" aria-label={t("prd.scrap.pareto")}>
      <div class="prd-toolbar">
        <h4>{t("prd.scrap.pareto")}</h4>
        <Select aria-label={t("prd.scrap.range")} value={days} options={[{ value: "7", label: t("prd.scrap.r7") }, { value: "30", label: t("prd.scrap.r30") }, { value: "90", label: t("prd.scrap.r90") }, { value: "all", label: t("prd.scrap.rall") }]} onChange={(e) => setDays(val(e))} />
        {canManage ? <Button size="sm" variant="secondary" onClick={() => setManage(true)}>{t("prd.scrap.manage")}</Button> : null}
      </div>
      {q.error ? <InlineAlert tone="warn">{t("prd.err")}</InlineAlert> : null}
      {!q.loading && !rows.length ? <EmptyState title={t("prd.scrap.none")} compact /> : null}
      {rows.length ? (
        <>
          <p class="prd-muted">{t("prd.scrap.total", { qty: formatNumber(Number(q.data!.totalQty)) })}</p>
          <ol class="prd-pareto-list">
            {rows.map((r) => (
              <li key={r.reasonCode}>
                <div class="prd-pareto-head">
                  <span>{r.label}{r.vital ? <StatusPill tone="warn">{t("prd.scrap.vital")}</StatusPill> : null}</span>
                  <span dir="ltr">{formatNumber(Number(r.qty))} · {pct100(r.pctX100)}% · {t("prd.scrap.cum", { pct: pct100(r.cumPctX100) })}</span>
                </div>
                <div class="prd-pareto-bar" role="img" aria-label={`${r.label} ${pct100(r.pctX100)}%`}><span style={{ width: `${barWidth(r.pctX100)}%` }} /></div>
              </li>
            ))}
          </ol>
        </>
      ) : null}
      {manage ? <ReasonsManager onClose={() => { setManage(false); void q.refetch(); }} /> : null}
    </section>
  );
}

function ReasonsManager({ onClose }: { onClose: () => void }) {
  const act = useAct();
  const reasons = useScrapReasons();
  const [f, setF] = useState({ code: "", label: "" });
  const err = reasonFormError(f, reasons.list);
  const add = async () => {
    const ok = await act.run(async () => { await api.post<unknown>("/production-execution/scrap-reasons", { code: f.code.trim(), label: f.label.trim() }); return true; }, t("prd.scrap.added"));
    if (ok) { setF({ code: "", label: "" }); await reasons.refetch(); }
  };
  const toggle = async (r: ScrapReason) => {
    const ok = await act.run(async () => { await api.patch<unknown>(`/production-execution/scrap-reasons/${r.id}`, { active: !r.active }); return true; }, t("prd.scrap.saved"));
    if (ok) await reasons.refetch();
  };
  const msg = err === "code" ? "prd.scrap.err.code" : err === "label" ? "prd.scrap.err.label" : err === "duplicate" ? "prd.scrap.err.dup" : null;
  return (
    <Dialog open onClose={onClose} title={t("prd.scrap.manageTitle")} footer={<Button variant="ghost" onClick={onClose}>{t("common.close")}</Button>}>
      <div class="prd-form">
        <InlineAlert tone="info">{t("prd.scrap.manageHint")}</InlineAlert>
        <ul class="prd-scrap-reasons">
          {reasons.list.map((r) => (
            <li key={r.id}>
              <span>{r.label} <small dir="ltr">({r.code})</small></span>
              <Button size="sm" variant="secondary" disabled={act.busy || (r.code === "other" && r.active)} onClick={() => void toggle(r)}>{r.active ? t("prd.scrap.disable") : t("prd.scrap.enable")}</Button>
            </li>
          ))}
        </ul>
        <Field label={t("prd.scrap.newLabel")}><Input value={f.label} maxLength={80} onInput={(e) => setF({ ...f, label: val(e) })} /></Field>
        <Field label={t("prd.scrap.newCode")} hint={t("prd.scrap.newCodeHint")}><Input dir="ltr" value={f.code} maxLength={40} onInput={(e) => setF({ ...f, code: val(e).toLowerCase() })} /></Field>
        {msg && (f.code || f.label) ? <InlineAlert tone="warn">{t(msg as CopyKey)}</InlineAlert> : null}
        <Button loading={act.busy} disabled={err !== null} onClick={() => void add()}>{t("prd.scrap.add")}</Button>
      </div>
    </Dialog>
  );
}
