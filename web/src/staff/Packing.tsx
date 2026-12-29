import "../copy/production";
import { useState } from "preact/hooks";
import { useAct } from "../admin/act";
import { api } from "../admin/api";
import { staffUser } from "../admin/session";
import { useQuery } from "../api/hooks";
import { t, type CopyKey } from "../copy";
import { Button, EmptyState, Field, InlineAlert, Input, Spinner, StatusPill } from "../design/components";
import { formatDateTime, formatNumber } from "../lib/format";
import { printLabels } from "./cartonLabel";
import { CARTON_MANAGE_ROLES, defaultPackQty, packFormError, packPayload, remainingToPack, type Carton, type PackOrder } from "./cartonCore";
import "./Production.css";

const val = (e: Event) => (e.target as HTMLInputElement).value;
const TONE = { packed: "warn", received: "success", voided: "neutral" } as const;

/** صفحة التعبئة (موبايل أولًا): اختار الأمر ← عدد القطع والكراتين ← اطبع الاستيكر (QR لكل كرتونة). */
export function Packing() {
  const orders = useQuery((signal) => api.get<PackOrder[]>("/cartons/pack-orders", { signal }), []);
  const [sel, setSel] = useState<PackOrder | null>(null);
  const [f, setF] = useState({ qty: "", count: "1" });
  const [voidId, setVoidId] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [popup, setPopup] = useState(false);
  const act = useAct();
  const recent = useQuery((signal) => (sel ? api.get<Carton[]>(`/cartons?orderId=${sel.id}&limit=20`, { signal }) : Promise.resolve([] as Carton[])), [sel?.id]);
  const canVoid = (CARTON_MANAGE_ROLES as readonly string[]).includes(staffUser()?.role ?? "");
  const list = Array.isArray(orders.data) ? orders.data : [];
  const err = packFormError(f);
  const refresh = async () => { await Promise.all([orders.refetch(), recent.refetch()]); };
  const pick = (o: PackOrder) => { setSel(o); setF({ qty: defaultPackQty(o), count: "1" }); setPopup(false); };

  const print = async () => {
    if (!sel) return;
    const made = await act.run(async () => api.post<Carton[]>("/cartons", packPayload(sel.id, f)), "");
    if (!made) return;
    setPopup(!(await printLabels(made)));
    await refresh();
  };
  const reprint = async (c: Carton) => {
    const one = await act.run(async () => api.get<Carton>(`/cartons/${c.id}/label`), "");
    if (one) setPopup(!(await printLabels([one])));
  };
  const doVoid = async () => {
    if (voidId === null) return;
    const ok = await act.run(async () => { await api.patch<unknown>(`/cartons/${voidId}/void`, { reason: reason.trim() }); return true; }, t("prd.ct.voided"));
    if (ok) { setVoidId(null); setReason(""); await refresh(); }
  };

  return (
    <div class="ad-page prd-my">
      <h1 class="ad-title">{t("prd.ct.title")}</h1>
      <p class="prd-muted">{t("prd.ct.sub")}</p>
      {orders.error ? <InlineAlert tone="danger" title={t("prd.err")}>{orders.error.message}</InlineAlert> : null}
      {orders.loading && !orders.data ? <Spinner /> : null}
      {popup ? <InlineAlert tone="warn">{t("prd.ct.popup")}</InlineAlert> : null}
      {sel ? (
        <section class="prd-my-card" data-status="running">
          <header class="prd-my-card__head"><strong>{t("prd.ct.selected", { name: sel.productName })}</strong><Button size="sm" variant="ghost" onClick={() => setSel(null)}>×</Button></header>
          <p class="prd-muted">{t("prd.ct.orderLine", { no: sel.orderNumber, qty: formatNumber(Number(sel.qty)), packed: formatNumber(sel.packedPieces), rem: formatNumber(remainingToPack(sel)) })}</p>
          <div class="prd-form">
            <Field label={t("prd.ct.qty")} required><Input inputMode="numeric" value={f.qty} onInput={(e) => setF({ ...f, qty: val(e) })} /></Field>
            <Field label={t("prd.ct.count")} required><Input inputMode="numeric" value={f.count} onInput={(e) => setF({ ...f, count: val(e) })} /></Field>
            {err ? <InlineAlert tone="warn">{t(`prd.ct.err.${err}` as CopyKey)}</InlineAlert> : <p class="prd-muted">{t("prd.ct.total", { n: formatNumber(Number(f.qty) * Number(f.count)) })}</p>}
          </div>
          <div class="prd-my-card__actions"><Button loading={act.busy} disabled={err !== null} onClick={() => void print()}>{t("prd.ct.print")}</Button></div>
          <h2 class="prd-my-sec__title">{t("prd.ct.recent")}</h2>
          {Array.isArray(recent.data) && recent.data.length ? (
            <ul class="prd-ho-list">
              {recent.data.map((c) => (
                <li key={c.id} class={c.status === "voided" ? "prd-ho-void" : undefined}>
                  <span>{t("prd.ct.cardLine", { code: c.cartonCode, qty: formatNumber(Number(c.qty)), when: formatDateTime(c.packedAt) })} <StatusPill tone={TONE[c.status]}>{t(`prd.ct.s.${c.status}` as CopyKey)}</StatusPill></span>
                  {c.status !== "voided" ? <Button size="sm" variant="secondary" onClick={() => void reprint(c)}>{t("prd.ct.reprint")}</Button> : null}
                  {c.status === "packed" && canVoid ? <Button size="sm" variant="ghost" onClick={() => { setVoidId(c.id); setReason(""); }}>{t("prd.ct.void")}</Button> : null}
                </li>
              ))}
            </ul>
          ) : <p class="prd-muted">{t("prd.ct.noRecent")}</p>}
          {voidId !== null ? (
            <div class="prd-form">
              <Field label={t("prd.ct.voidReason")} required><Input value={reason} onInput={(e) => setReason(val(e))} /></Field>
              <Button variant="secondary" loading={act.busy} disabled={reason.trim().length < 3} onClick={() => void doVoid()}>{t("prd.ct.void")}</Button>
            </div>
          ) : null}
        </section>
      ) : (
        <section class="prd-my-sec">
          <h2 class="prd-my-sec__title">{t("prd.ct.orders")}</h2>
          {!orders.loading && list.length === 0 ? <EmptyState title={t("prd.ct.noOrders")} compact /> : null}
          {list.map((o) => (
            <article key={o.id} class="prd-my-card">
              <header class="prd-my-card__head"><strong>{o.productName}{o.lengthM ? ` | ${t("prd.ct.length")} ${formatNumber(Number(o.lengthM))} ${t("prd.ct.m")}` : ""}</strong></header>
              <p class="prd-muted">{t("prd.ct.orderLine", { no: o.orderNumber, qty: formatNumber(Number(o.qty)), packed: formatNumber(o.packedPieces), rem: formatNumber(remainingToPack(o)) })}</p>
              <div class="prd-my-card__actions"><Button onClick={() => pick(o)}>{t("prd.ct.pick")}</Button></div>
            </article>
          ))}
        </section>
      )}
    </div>
  );
}
