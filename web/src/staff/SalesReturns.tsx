import "../copy/salesReturns";
import { useState } from "preact/hooks";
import { api } from "../admin/api";
import { useAct } from "../admin/act";
import { useQuery } from "../api/hooks";
import { t, type CopyKey } from "../copy";
import { Button, DataTable, Dialog, EmptyState, Field, InlineAlert, Input, Select, StatusPill, Tabs, Textarea, useToast, type Column } from "../design/components";
import { Plus, Printer } from "../design/icons";
import { formatDateTime, formatMoney, formatNumber } from "../lib/format";
import { printCreditNote } from "./creditNotePrint";
import {
  RETURN_TONE, cancellable, inspectProblem, n3, newProblem, nextStepFor, reasonOk, receiveProblem,
  type CreditNote, type ListFlags, type OrderInfo, type ReturnDetail, type ReturnRow, type Split,
} from "./salesReturnsCore";
import type { WhItem } from "./warehousesCore";
import "./Stock.css";
import "./Warehouses.css";

interface ListDto extends ListFlags { items: ReturnRow[] }
interface WhListDto { items: WhItem[] }
const refreshNav = () => window.dispatchEvent(new Event("hyper:nav-refresh"));
const text = (e: Event) => (e.currentTarget as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement).value;
const NEW_PROBLEM = { reason: "sr.p.reason", no_lines: "sr.p.no_lines", bad_qty: "sr.p.bad_qty", over: "sr.p.over" } as const;
const RECV_PROBLEM = { no_wh: "sr.p.no_wh", bad_qty: "sr.p.recv_bad", over: "sr.p.recv_over" } as const;
const INSP_PROBLEM = { bad_qty: "sr.p.insp_bad", mismatch: "sr.p.insp_mismatch" } as const;

function NewDialog({ presetOrder, onClose, onDone }: { presetOrder: string; onClose: () => void; onDone: (id: number) => void }) {
  const act = useAct();
  const toast = useToast();
  const [orderId, setOrderId] = useState(presetOrder);
  const [info, setInfo] = useState<OrderInfo | null>(null);
  const [qty, setQty] = useState<Record<number, string>>({});
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const find = async () => {
    const id = Number(orderId);
    if (!Number.isInteger(id) || id <= 0) return;
    const r = await act.run(() => api.get<OrderInfo>(`/sales-returns/order/${id}`));
    if (r) { setInfo(r); setQty({}); }
  };
  const problem = info ? newProblem(reason, qty, info.items) : null;
  const send = async () => {
    setTried(true);
    if (!info || problem) return;
    const lines = info.items.filter((i) => (qty[i.id] ?? "").trim() !== "").map((i) => ({ orderItemId: i.id, qty: (qty[i.id] ?? "").trim() }));
    const r = await act.run(() => api.post<{ id: number; number: string }>("/sales-returns", { orderId: info.order.id, reason: reason.trim(), lines }));
    if (r) {
      toast({ tone: "success", message: t("sr.sent", { n: r.number }) });
      refreshNav();
      onDone(r.id);
    }
  };
  return (
    <Dialog open size="lg" onClose={onClose} title={t("sr.new.title")} description={t("sr.new.hint")}
      footer={<><Button variant="ghost" onClick={onClose}>{t("sr.close")}</Button>{info ? <Button loading={act.busy} onClick={() => void send()}>{t("sr.new.send")}</Button> : null}</>}>
      <div class="inv-form">
        <Field label={t("sr.new.order")}>
          <Input type="number" inputMode="numeric" min="1" value={orderId} onInput={(e) => { setOrderId(text(e)); setInfo(null); }} />
        </Field>
        {!info ? <Button variant="secondary" loading={act.busy} onClick={() => void find()}>{t("sr.new.find")}</Button> : null}
        {info && !info.order.invoiceNumber ? <InlineAlert tone="warn" title={t("sr.new.noInvoice")}>{t("sr.new.noInvoice")}</InlineAlert> : null}
        {info && info.order.invoiceNumber ? (
          <>
            <p class="wh-meta">{t("sr.d.sub", { o: info.order.orderNumber, i: info.order.invoiceNumber })}</p>
            {info.items.length === 0 ? <InlineAlert tone="info" title={t("sr.new.noItems")}>{t("sr.new.noItems")}</InlineAlert> : null}
            {info.items.map((i) => (
              <div class="wt-line" key={i.id}>
                <div><strong>{i.description}</strong><p class="wh-meta">{t("sr.new.returnable", { q: formatNumber(n3(i.returnable)) })}</p></div>
                <Field label={t("sr.new.qty")}><Input type="number" inputMode="decimal" min="0" value={qty[i.id] ?? ""} onInput={(e) => { const v = text(e); setQty((q) => ({ ...q, [i.id]: v })); }} /></Field>
              </div>
            ))}
            <Field label={t("sr.new.reason")} hint={t("sr.new.reasonHint")}><Textarea rows={2} maxLength={500} value={reason} onInput={(e) => setReason(text(e))} /></Field>
            {tried && problem ? <InlineAlert tone="warn" title={t(NEW_PROBLEM[problem] as CopyKey)}>{t(NEW_PROBLEM[problem] as CopyKey)}</InlineAlert> : null}
          </>
        ) : null}
      </div>
    </Dialog>
  );
}

function DetailDialog({ id, flags, onClose, onDone }: { id: number; flags: ListFlags; onClose: () => void; onDone: () => void }) {
  const act = useAct();
  const toast = useToast();
  const q = useQuery((signal) => api.get<ReturnDetail>(`/sales-returns/${id}`, { signal }), [id]);
  const whs = useQuery((signal) => api.get<WhListDto>("/warehouses", { signal }), []);
  const d = q.data;
  const step = d ? nextStepFor(d.status, flags) : null;
  const [mode, setMode] = useState<"approve" | "reject" | "cancel" | null>(null);
  const [why, setWhy] = useState("");
  const [wh, setWh] = useState("");
  const [recv, setRecv] = useState<Record<number, string>>({});
  const [split, setSplit] = useState<Record<number, Split>>({});
  const [tried, setTried] = useState(false);
  const lines = d?.lines ?? [];
  const recvOf = (lid: number, requested: string) => recv[lid] ?? String(n3(requested));
  const splitOf = (lid: number, received: string | null): Split => split[lid] ?? { good: String(n3(received)), scrap: "0" };
  const done = () => { refreshNav(); onDone(); };
  const finished = (whs.data?.items ?? []).filter((w) => w.active && w.kind === "finished");

  const receive = async () => {
    setTried(true);
    const map: Record<number, string> = {};
    for (const l of lines) map[l.id] = recvOf(l.id, l.qtyRequested);
    if (receiveProblem(wh, lines, map)) return;
    const r = await act.run(() => api.post(`/sales-returns/${id}/receive`, { warehouseId: Number(wh), lines: lines.map((l) => ({ lineId: l.id, qtyReceived: map[l.id]!.trim() })) }), t("sr.d.recv.ok"));
    if (r !== undefined) done();
  };
  const inspect = async () => {
    setTried(true);
    const map: Record<number, Split> = {};
    for (const l of lines) map[l.id] = splitOf(l.id, l.qtyReceived);
    if (inspectProblem(lines, map)) return;
    const r = await act.run(() => api.post(`/sales-returns/${id}/inspect`, { lines: lines.map((l) => ({ lineId: l.id, qtyGood: map[l.id]!.good.trim(), qtyScrap: map[l.id]!.scrap.trim() })) }), t("sr.d.insp.ok"));
    if (r !== undefined) done();
  };
  const decide = async () => {
    setTried(true);
    if (!mode) return;
    if (mode === "approve") {
      const r = await act.run(() => api.post(`/sales-returns/${id}/approve`, { note: why.trim() || null }), t("sr.d.approve.ok"));
      if (r !== undefined) done();
      return;
    }
    if (!reasonOk(why)) return;
    const r = mode === "reject"
      ? await act.run(() => api.post(`/sales-returns/${id}/reject`, { reason: why.trim() }), t("sr.d.reject.ok"))
      : await act.run(() => api.post(`/sales-returns/${id}/cancel`, { reason: why.trim() }), t("sr.d.cancel.ok"));
    if (r !== undefined) done();
  };
  const print = async () => {
    if (!d?.creditNoteId) return;
    const n = await act.run(() => api.get<CreditNote>(`/credit-notes/${d.creditNoteId}`));
    if (n && !printCreditNote(n)) toast({ tone: "warn", message: t("sr.d.printBlocked") });
  };

  const recvMap = Object.fromEntries(lines.map((l) => [l.id, recvOf(l.id, l.qtyRequested)]));
  const splitMap = Object.fromEntries(lines.map((l) => [l.id, splitOf(l.id, l.qtyReceived)]));
  const rp = d && step === "receive" ? receiveProblem(wh, lines, recvMap) : null;
  const ip = d && step === "inspect" ? inspectProblem(lines, splitMap) : null;
  const canCancel = d ? cancellable(d.status, flags) : false;

  return (
    <Dialog open size="lg" onClose={onClose} title={t("sr.d.title", { n: d?.number ?? "" })} description={d ? t("sr.d.sub", { o: d.orderNumber, i: d.invoiceNumber }) : undefined}
      footer={
        <>
          <Button variant="ghost" onClick={mode ? () => { setMode(null); setWhy(""); setTried(false); } : onClose}>{t(mode ? "sr.d.back" : "sr.close")}</Button>
          {d && !mode && step === "receive" ? <Button loading={act.busy} onClick={() => void receive()}>{t("sr.d.recv.go")}</Button> : null}
          {d && !mode && step === "inspect" ? <Button loading={act.busy} onClick={() => void inspect()}>{t("sr.d.insp.go")}</Button> : null}
          {d && !mode && step === "decide" ? <Button onClick={() => setMode("approve")}>{t("sr.d.approve")}</Button> : null}
          {d && !mode && step === "decide" ? <Button variant="danger" onClick={() => setMode("reject")}>{t("sr.d.reject")}</Button> : null}
          {d && !mode && canCancel ? <Button variant="secondary" onClick={() => setMode("cancel")}>{t("sr.d.cancel")}</Button> : null}
          {d && !mode && d.status === "approved" && d.creditNoteId ? <Button variant="secondary" icon={Printer} loading={act.busy} onClick={() => void print()}>{t("sr.d.print")}</Button> : null}
          {mode ? <Button variant={mode === "approve" ? "primary" : "danger"} loading={act.busy} onClick={() => void decide()}>{t(mode === "approve" ? "sr.d.confirmApprove" : mode === "reject" ? "sr.d.confirmReject" : "sr.d.confirmCancel")}</Button> : null}
        </>
      }>
      {q.error ? <InlineAlert tone="danger" title={t("sr.loadFail")}>{q.error.message}</InlineAlert> : null}
      {d ? (
        <div class="inv-form">
          <div class="wh-pills"><StatusPill tone={RETURN_TONE[d.status]}>{t(`sr.status.${d.status}` as CopyKey)}</StatusPill></div>
          <p class="wh-meta">{t("sr.d.reason", { r: d.reason })}</p>
          {d.warehouseName ? <p class="wh-meta">{t("sr.d.wh", { w: d.warehouseName })}</p> : null}
          {d.status === "approved" || d.status === "inspected" ? <p class="wh-meta">{t("sr.d.credit", { v: formatMoney(Number(d.creditTotal)) })}</p> : null}
          {d.creditNoteNumber ? <p class="wh-meta">{t("sr.d.cn", { n: d.creditNoteNumber })}</p> : null}
          {d.decisionNote ? <p class="inv-muted">{t("sr.d.decisionNote", { n: d.decisionNote })}</p> : null}
          {d.status === "received" || d.status === "inspected" ? <InlineAlert tone="info" title={t("sr.d.holdNote")}>{t("sr.d.holdNote")}</InlineAlert> : null}
          {step === "receive" ? (
            <Field label={t("sr.d.recv.wh")} error={tried && !wh ? t("sr.p.no_wh") : null}>
              <Select value={wh} options={[{ value: "", label: t("sr.d.recv.pick") }, ...finished.map((w) => ({ value: String(w.id), label: w.name }))]} onChange={(e) => setWh(text(e))} />
            </Field>
          ) : null}
          {lines.map((l) => {
            const s = splitOf(l.id, l.qtyReceived);
            return (
              <div class="wt-line" key={l.id}>
                <div><strong>{l.description}</strong><p class="wh-meta">{t("sr.d.requested")}: {formatNumber(n3(l.qtyRequested))}{l.qtyReceived !== null ? ` • ${t("sr.d.received")}: ${formatNumber(n3(l.qtyReceived))}` : ""}{l.creditAmount !== null && d.status !== "requested" && d.status !== "received" ? ` • ${t("sr.d.creditLine")}: ${formatMoney(Number(l.creditAmount))}` : ""}</p></div>
                {step === "receive" && !mode ? (
                  <Field label={t("sr.d.recv.qty")}><Input type="number" inputMode="decimal" min="0" value={recvOf(l.id, l.qtyRequested)} onInput={(e) => { const v = text(e); setRecv((r) => ({ ...r, [l.id]: v })); }} /></Field>
                ) : null}
                {step === "inspect" && !mode ? (
                  <>
                    <Field label={t("sr.d.good")}><Input type="number" inputMode="decimal" min="0" value={s.good} onInput={(e) => { const v = text(e); setSplit((m) => ({ ...m, [l.id]: { ...splitOf(l.id, l.qtyReceived), good: v } })); }} /></Field>
                    <Field label={t("sr.d.scrap")}><Input type="number" inputMode="decimal" min="0" value={s.scrap} onInput={(e) => { const v = text(e); setSplit((m) => ({ ...m, [l.id]: { ...splitOf(l.id, l.qtyReceived), scrap: v } })); }} /></Field>
                  </>
                ) : l.qtyGood !== null ? (
                  <p class="wh-meta">{t("sr.d.good")}: {formatNumber(n3(l.qtyGood))} • {t("sr.d.scrap")}: {formatNumber(n3(l.qtyScrap))}</p>
                ) : null}
              </div>
            );
          })}
          {tried && rp ? <InlineAlert tone="warn" title={t(RECV_PROBLEM[rp] as CopyKey)}>{t(RECV_PROBLEM[rp] as CopyKey)}</InlineAlert> : null}
          {tried && ip ? <InlineAlert tone="warn" title={t(INSP_PROBLEM[ip] as CopyKey)}>{t(INSP_PROBLEM[ip] as CopyKey)}</InlineAlert> : null}
          {mode ? (
            <Field label={t(mode === "approve" ? "sr.d.note" : "sr.d.why")} hint={mode === "approve" ? undefined : t("sr.d.whyHint")} error={tried && mode !== "approve" && !reasonOk(why) ? t("sr.d.whyBad") : null}>
              <Textarea rows={2} maxLength={500} value={why} onInput={(e) => setWhy(text(e))} />
            </Field>
          ) : null}
        </div>
      ) : null}
    </Dialog>
  );
}

/** صفحة مرتجعات المبيعات: «مستنية إجرائي» و«الكل»، طلب مرتجع، استلام/فحص (المخزن)، اعتماد/رفض (الإدارة العليا) وطباعة الإشعار. */
export function SalesReturns() {
  const q = useQuery((signal) => api.get<ListDto>("/sales-returns", { signal }), []);
  const preset = new URLSearchParams(location.search).get("order") ?? "";
  const [tab, setTab] = useState("awaiting");
  const [open, setOpen] = useState<number | null>(null);
  const [adding, setAdding] = useState(preset !== "");
  const flags: ListFlags = { canRequest: !!q.data?.canRequest, canWarehouse: !!q.data?.canWarehouse, canDecide: !!q.data?.canDecide };
  const items = q.data?.items ?? [];
  const awaiting = items.filter((r) => nextStepFor(r.status, flags) !== null);
  const done = () => { setOpen(null); setAdding(false); void q.refetch(); };
  const columns: Column<ReturnRow>[] = [
    { key: "no", header: t("sr.col.no"), cell: (r) => r.number, mobile: "title" },
    { key: "order", header: t("sr.col.order"), cell: (r) => r.orderNumber },
    { key: "cust", header: t("sr.col.customer"), cell: (r) => r.customerName ?? "—", mobile: "hide" },
    { key: "credit", header: t("sr.col.credit"), cell: (r) => (r.status === "approved" || r.status === "inspected" ? formatMoney(Number(r.creditTotal)) : "—"), numeric: true, mobile: "hide" },
    { key: "when", header: t("sr.col.when"), cell: (r) => formatDateTime(r.requestedAt), mobile: "hide" },
    { key: "status", header: t("sr.col.status"), cell: (r) => <StatusPill tone={RETURN_TONE[r.status]}>{t(`sr.status.${r.status}` as CopyKey)}</StatusPill> },
    { key: "open", header: "", cell: (r) => <Button size="sm" variant="secondary" onClick={() => setOpen(r.id)}>{t("sr.open")}</Button> },
  ];
  const table = (rows: ReturnRow[]) => <DataTable columns={columns} rows={rows} rowKey={(r) => r.id} caption={t("sr.title")} loading={q.loading} empty={<EmptyState title={t("sr.empty")} compact />} />;
  return (
    <div class="ad-page">
      <h1 class="ad-title">{t("sr.title")}</h1>
      <p class="st-login__sub">{t("sr.sub")}</p>
      {q.error ? <InlineAlert tone="danger" title={t("sr.loadFail")} action={<Button size="sm" variant="secondary" onClick={() => void q.refetch()}>{t("sr.retry")}</Button>}>{q.error.message}</InlineAlert> : null}
      <div class="wh-bar">{q.data?.canRequest ? <Button icon={Plus} onClick={() => setAdding(true)}>{t("sr.new")}</Button> : null}</div>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "awaiting", label: `${t("sr.tab.awaiting")} (${formatNumber(awaiting.length)})`, panel: table(awaiting) }, { id: "all", label: t("sr.tab.all"), panel: table(items) }]} />
      {adding ? <NewDialog presetOrder={preset} onClose={() => setAdding(false)} onDone={(id) => { setAdding(false); void q.refetch(); setOpen(id); }} /> : null}
      {open !== null ? <DetailDialog id={open} flags={flags} onClose={() => setOpen(null)} onDone={done} /> : null}
    </div>
  );
}
