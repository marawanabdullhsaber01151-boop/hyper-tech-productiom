import "../copy/supplierReturns";
import { useState } from "preact/hooks";
import { api } from "../admin/api";
import { useAct } from "../admin/act";
import { useQuery } from "../api/hooks";
import { t, type CopyKey } from "../copy";
import { Button, DataTable, Dialog, EmptyState, Field, InlineAlert, Input, Select, StatusPill, Tabs, Textarea, useToast, type Column } from "../design/components";
import { Plus, Printer } from "../design/icons";
import { formatDateTime, formatMoney, formatNumber } from "../lib/format";
import { printDebitNote } from "./debitNotePrint";
import type { Receipt } from "./receivingCore";
import {
  RTV_TONE, cancellable, n3, newProblem, nextStepFor, previewTotal, reasonOk, returnableReceipt,
  type DebitNote, type ListFlags, type ReceiptInfo, type RtvDetail, type RtvRow,
} from "./supplierReturnsCore";
import "./Stock.css";
import "./Warehouses.css";

interface ListDto extends ListFlags { items: RtvRow[] }
const refreshNav = () => window.dispatchEvent(new Event("hyper:nav-refresh"));
const text = (e: Event) => (e.currentTarget as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement).value;
const NEW_PROBLEM = { reason: "vr.p.reason", no_lines: "vr.p.no_lines", bad_qty: "vr.p.bad_qty", over: "vr.p.over" } as const;

function NewDialog({ presetReceipt, onClose, onDone }: { presetReceipt: string; onClose: () => void; onDone: (id: number) => void }) {
  const act = useAct();
  const toast = useToast();
  const receipts = useQuery((signal) => api.get<Receipt[]>("/purchases/receipts", { signal }), []);
  const [receiptId, setReceiptId] = useState(presetReceipt);
  const [info, setInfo] = useState<ReceiptInfo | null>(null);
  const [qty, setQty] = useState<Record<number, string>>({});
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const eligible = (Array.isArray(receipts.data) ? receipts.data : []).filter((r) => returnableReceipt(r.status));
  const find = async () => {
    const id = Number(receiptId);
    if (!Number.isInteger(id) || id <= 0) return;
    const r = await act.run(() => api.get<ReceiptInfo>(`/supplier-returns/receipt/${id}`));
    if (r) { setInfo(r); setQty({}); }
  };
  const lines = info?.lines ?? [];
  const problem = info ? newProblem(reason, qty, lines) : null;
  const send = async () => {
    setTried(true);
    if (!info || problem) return;
    const picked = lines.filter((l) => (qty[l.id] ?? "").trim() !== "").map((l) => ({ receiptLineId: l.id, qty: (qty[l.id] ?? "").trim() }));
    const r = await act.run(() => api.post<{ id: number; number: string }>("/supplier-returns", { receiptId: info.receipt.id, reason: reason.trim(), lines: picked }));
    if (r) {
      toast({ tone: "success", message: t("vr.sent", { n: r.number }) });
      refreshNav();
      onDone(r.id);
    }
  };
  const blocked = info && !returnableReceipt(info.receipt.status);
  return (
    <Dialog open size="lg" onClose={onClose} title={t("vr.new.title")} description={t("vr.new.hint")}
      footer={<><Button variant="ghost" onClick={onClose}>{t("vr.close")}</Button>{info && !blocked ? <Button loading={act.busy} onClick={() => void send()}>{t("vr.new.send")}</Button> : null}</>}>
      <div class="inv-form">
        <Field label={t("vr.new.receipt")}>
          <Select value={receiptId} options={[{ value: "", label: t("vr.new.pick") }, ...eligible.map((r) => ({ value: String(r.id), label: `${r.receiptNumber} • ${r.poNumber} • ${r.supplierName ?? "-"}` }))]} onChange={(e) => { setReceiptId(text(e)); setInfo(null); }} />
        </Field>
        {!receipts.loading && eligible.length === 0 ? <InlineAlert tone="info" title={t("vr.new.noReceipts")}>{t("vr.new.noReceipts")}</InlineAlert> : null}
        {!info ? <Button variant="secondary" loading={act.busy} onClick={() => void find()}>{t("vr.new.find")}</Button> : null}
        {blocked ? <InlineAlert tone="warn" title={t("vr.new.notReturnable")}>{t("vr.new.notReturnable")}</InlineAlert> : null}
        {info && !blocked ? (
          <>
            <p class="wh-meta">{t("vr.d.sub", { o: info.receipt.poNumber, r: info.receipt.receiptNumber })}</p>
            {lines.length === 0 ? <InlineAlert tone="info" title={t("vr.new.noItems")}>{t("vr.new.noItems")}</InlineAlert> : null}
            {lines.map((l) => (
              <div class="wt-line" key={l.id}>
                <div><strong>{l.description}</strong><p class="wh-meta">{t("vr.new.returnable", { q: formatNumber(n3(l.returnable)) })} • {t("vr.d.price")}: {formatMoney(Number(l.unitPrice))}</p></div>
                <Field label={t("vr.new.qty")}><Input type="number" inputMode="decimal" min="0" value={qty[l.id] ?? ""} onInput={(e) => { const v = text(e); setQty((q) => ({ ...q, [l.id]: v })); }} /></Field>
              </div>
            ))}
            <p class="wh-meta">{t("vr.new.total", { v: formatMoney(previewTotal(qty, lines)) })}</p>
            <Field label={t("vr.new.reason")} hint={t("vr.new.reasonHint")}><Textarea rows={2} maxLength={500} value={reason} onInput={(e) => setReason(text(e))} /></Field>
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
  const q = useQuery((signal) => api.get<RtvDetail>(`/supplier-returns/${id}`, { signal }), [id]);
  const d = q.data;
  const step = d ? nextStepFor(d.status, flags) : null;
  const [mode, setMode] = useState<"approve" | "reject" | "cancel" | null>(null);
  const [why, setWhy] = useState("");
  const [tried, setTried] = useState(false);
  const done = () => { refreshNav(); onDone(); };
  const back = () => { setMode(null); setWhy(""); setTried(false); };

  const dispatch = async () => {
    const r = await act.run(() => api.post(`/supplier-returns/${id}/dispatch`, {}), t("vr.d.dispatch.ok"));
    if (r !== undefined) done();
  };
  const decide = async () => {
    setTried(true);
    if (!mode) return;
    if (mode === "approve") {
      const r = await act.run(() => api.post(`/supplier-returns/${id}/approve`, { note: why.trim() || null }), t("vr.d.approve.ok"));
      if (r !== undefined) done();
      return;
    }
    if (!reasonOk(why)) return;
    const r = mode === "reject"
      ? await act.run(() => api.post(`/supplier-returns/${id}/reject`, { reason: why.trim() }), t("vr.d.reject.ok"))
      : await act.run(() => api.post(`/supplier-returns/${id}/cancel`, { reason: why.trim() }), t("vr.d.cancel.ok"));
    if (r !== undefined) done();
  };
  const print = async () => {
    if (!d?.debitNoteId) return;
    const n = await act.run(() => api.get<DebitNote>(`/debit-notes/${d.debitNoteId}`));
    if (n && !printDebitNote(n)) toast({ tone: "warn", message: t("vr.d.printBlocked") });
  };
  const canCancel = d ? cancellable(d.status, flags) : false;

  return (
    <Dialog open size="lg" onClose={onClose} title={t("vr.d.title", { n: d?.number ?? "" })} description={d ? t("vr.d.sub", { o: d.poNumber, r: d.receiptNumber }) : undefined}
      footer={
        <>
          <Button variant="ghost" onClick={mode ? back : onClose}>{t(mode ? "vr.d.back" : "vr.close")}</Button>
          {d && !mode && step === "decide" ? <Button onClick={() => setMode("approve")}>{t("vr.d.approve")}</Button> : null}
          {d && !mode && step === "decide" ? <Button variant="danger" onClick={() => setMode("reject")}>{t("vr.d.reject")}</Button> : null}
          {d && !mode && step === "dispatch" ? <Button loading={act.busy} onClick={() => void dispatch()}>{t("vr.d.dispatch")}</Button> : null}
          {d && !mode && canCancel ? <Button variant="secondary" onClick={() => setMode("cancel")}>{t("vr.d.cancel")}</Button> : null}
          {d && !mode && d.status === "dispatched" && d.debitNoteId ? <Button variant="secondary" icon={Printer} loading={act.busy} onClick={() => void print()}>{t("vr.d.print")}</Button> : null}
          {mode ? <Button variant={mode === "approve" ? "primary" : "danger"} loading={act.busy} onClick={() => void decide()}>{t(mode === "approve" ? "vr.d.confirmApprove" : mode === "reject" ? "vr.d.confirmReject" : "vr.d.confirmCancel")}</Button> : null}
        </>
      }>
      {q.error ? <InlineAlert tone="danger" title={t("vr.loadFail")}>{q.error.message}</InlineAlert> : null}
      {d ? (
        <div class="inv-form">
          <div class="wh-pills"><StatusPill tone={RTV_TONE[d.status]}>{t(`vr.status.${d.status}` as CopyKey)}</StatusPill></div>
          {d.supplierName ? <p class="wh-meta">{t("vr.d.supplier", { s: d.supplierName })}</p> : null}
          <p class="wh-meta">{t("vr.d.reason", { r: d.reason })}</p>
          {d.warehouseName ? <p class="wh-meta">{t("vr.d.wh", { w: d.warehouseName })}</p> : null}
          <p class="wh-meta">{t("vr.d.total", { v: formatMoney(Number(d.debitTotal)) })}</p>
          {d.debitNoteNumber ? <p class="wh-meta">{t("vr.d.dn", { n: d.debitNoteNumber })}</p> : null}
          {d.decisionNote ? <p class="inv-muted">{t("vr.d.decisionNote", { n: d.decisionNote })}</p> : null}
          {d.lines.map((l) => (
            <div class="wt-line" key={l.id}>
              <div><strong>{l.description}</strong><p class="wh-meta">{t("vr.d.qty")}: {formatNumber(n3(l.qty))} • {t("vr.d.price")}: {formatMoney(Number(l.unitPrice))} • {t("vr.d.amount")}: {formatMoney(Number(l.amount))}</p></div>
            </div>
          ))}
          {step === "dispatch" && !mode ? <InlineAlert tone="info" title={t("vr.d.dispatchHint")}>{t("vr.d.dispatchHint")}</InlineAlert> : null}
          {mode ? (
            <Field label={t(mode === "approve" ? "vr.d.note" : "vr.d.why")} hint={mode === "approve" ? undefined : t("vr.d.whyHint")} error={tried && mode !== "approve" && !reasonOk(why) ? t("vr.d.whyBad") : null}>
              <Textarea rows={2} maxLength={500} value={why} onInput={(e) => setWhy(text(e))} />
            </Field>
          ) : null}
        </div>
      ) : null}
    </Dialog>
  );
}

/** صفحة مرتجعات الموردين: «مستنية إجرائي» و«الكل»، طلب مرتجع، اعتماد/رفض (مشتريات/إدارة)، صرف من المخزن وطباعة إشعار المدين. */
export function SupplierReturns() {
  const q = useQuery((signal) => api.get<ListDto>("/supplier-returns", { signal }), []);
  const preset = new URLSearchParams(location.search).get("receipt") ?? "";
  const [tab, setTab] = useState("awaiting");
  const [open, setOpen] = useState<number | null>(null);
  const [adding, setAdding] = useState(preset !== "");
  const flags: ListFlags = { canRequest: !!q.data?.canRequest, canDecide: !!q.data?.canDecide, canWarehouse: !!q.data?.canWarehouse };
  const items = q.data?.items ?? [];
  const awaiting = items.filter((r) => nextStepFor(r.status, flags) !== null);
  const done = () => { setOpen(null); setAdding(false); void q.refetch(); };
  const columns: Column<RtvRow>[] = [
    { key: "no", header: t("vr.col.no"), cell: (r) => r.number, mobile: "title" },
    { key: "po", header: t("vr.col.po"), cell: (r) => r.poNumber },
    { key: "sup", header: t("vr.col.supplier"), cell: (r) => r.supplierName ?? "—", mobile: "hide" },
    { key: "total", header: t("vr.col.total"), cell: (r) => formatMoney(Number(r.debitTotal)), numeric: true, mobile: "hide" },
    { key: "when", header: t("vr.col.when"), cell: (r) => formatDateTime(r.requestedAt), mobile: "hide" },
    { key: "status", header: t("vr.col.status"), cell: (r) => <StatusPill tone={RTV_TONE[r.status]}>{t(`vr.status.${r.status}` as CopyKey)}</StatusPill> },
    { key: "open", header: "", cell: (r) => <Button size="sm" variant="secondary" onClick={() => setOpen(r.id)}>{t("vr.open")}</Button> },
  ];
  const table = (rows: RtvRow[]) => <DataTable columns={columns} rows={rows} rowKey={(r) => r.id} caption={t("vr.title")} loading={q.loading} empty={<EmptyState title={t("vr.empty")} compact />} />;
  return (
    <div class="ad-page">
      <h1 class="ad-title">{t("vr.title")}</h1>
      <p class="st-login__sub">{t("vr.sub")}</p>
      {q.error ? <InlineAlert tone="danger" title={t("vr.loadFail")} action={<Button size="sm" variant="secondary" onClick={() => void q.refetch()}>{t("vr.retry")}</Button>}>{q.error.message}</InlineAlert> : null}
      <div class="wh-bar">{q.data?.canRequest ? <Button icon={Plus} onClick={() => setAdding(true)}>{t("vr.new")}</Button> : null}</div>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "awaiting", label: `${t("vr.tab.awaiting")} (${formatNumber(awaiting.length)})`, panel: table(awaiting) }, { id: "all", label: t("vr.tab.all"), panel: table(items) }]} />
      {adding ? <NewDialog presetReceipt={preset} onClose={() => setAdding(false)} onDone={(id) => { setAdding(false); void q.refetch(); setOpen(id); }} /> : null}
      {open !== null ? <DetailDialog id={open} flags={flags} onClose={() => setOpen(null)} onDone={done} /> : null}
    </div>
  );
}
