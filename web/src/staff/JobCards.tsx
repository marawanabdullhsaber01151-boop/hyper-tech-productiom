import "../copy/production";
import { useState } from "preact/hooks";
import { useAct } from "../admin/act";
import { api } from "../admin/api";
import { useQuery } from "../api/hooks";
import { t, type CopyKey } from "../copy";
import { Button, DataTable, Dialog, EmptyState, Field, InlineAlert, Input, Select, StatusPill, type Column } from "../design/components";
import { Plus } from "../design/icons";
import { formatNumber } from "../lib/format";
import { useExecutableOrders } from "./ProductionExecution";
import { ScrapReasonSelect, useScrapReasons } from "./ScrapReasons";
import { DOWNTIME_REASONS } from "./executionCore";
import { HandoverDialog } from "./Handover";
import { CARD_TONE, assignError, canHandover, assignPayload, cardActions, elapsedMin, finishError, finishPayload, machineIssue, netMin, type AssignForm, type JobCard, type MachineLite, type OpLite, type WorkerLite } from "./jobCardsCore";

const val = (e: Event) => (e.target as HTMLInputElement).value;
const fmt = (s: string) => formatNumber(Number(s));
interface Lookups { machines: MachineLite[]; workers: WorkerLite[]; batches: { id: number; batchNumber: string; plannedQty: string }[]; operations: OpLite[]; today: string }
interface WorkerRow { id: number; code: string; name: string; userId: number | null; active: boolean }

export function JobCards() {
  const [status, setStatus] = useState("");
  const [orderId, setOrderId] = useState("");
  const { list: orders } = useExecutableOrders();
  const qs = new URLSearchParams({ ...(status ? { status } : {}), ...(orderId ? { orderId } : {}) }).toString();
  const q = useQuery((signal) => api.get<JobCard[]>(`/job-cards${qs ? `?${qs}` : ""}`, { signal }), [qs]);
  const meta = useQuery((signal) => api.get<{ canManage: boolean; canOwn: boolean }>("/job-cards/me", { signal }).catch(() => ({ canManage: false, canOwn: false })), []);
  const rows = Array.isArray(q.data) ? q.data : [];
  const canManage = meta.data?.canManage ?? false;
  const [dlg, setDlg] = useState<null | { kind: "assign" } | { kind: "workers" } | { kind: "start" | "finish" | "cancel" | "stop" | "handover"; card: JobCard }>(null);
  const done = async () => { setDlg(null); await q.refetch(); };
  const act = useAct();
  const resume = async (c: JobCard) => {
    const ok = await act.run(async () => { await api.post<unknown>(`/job-cards/${c.id}/stoppage/end`, {}); return true; }, t("prd.jc.resumed"));
    if (ok) await q.refetch();
  };

  const columns: Column<JobCard>[] = [
    { key: "no", header: t("prd.jc.col.card"), cell: (c) => <strong>{c.cardNumber}</strong>, mobile: "title" },
    { key: "op", header: t("prd.jc.col.op"), cell: (c) => `${c.operationNo} · ${c.operationName}` },
    { key: "machine", header: t("prd.jc.col.machine"), cell: (c) => `${c.machineCode} ${c.machineName}`, mobile: "hide" },
    { key: "worker", header: t("prd.jc.col.worker"), cell: (c) => c.workerName },
    { key: "qty", header: t("prd.jc.col.qty"), cell: (c) => (c.status === "done" ? `${fmt(c.goodQty)} / ${fmt(c.plannedQty)}` : fmt(c.plannedQty)), numeric: true },
    { key: "handed", header: t("prd.jc.col.handed"), cell: (c) => (c.status === "done" ? <>{t("prd.jc.handedOf", { handed: fmt(c.handedQty), good: fmt(c.goodQty) })}{c.shiftClosureId !== null ? <> · {t("prd.jc.closedShift")}</> : null}</> : ""), mobile: "hide" },
    { key: "time", header: t("prd.jc.col.time"), cell: (c) => {
      const m = elapsedMin(c.startedAt, c.endedAt);
      if (m === null) return c.openStoppageId ? t("prd.jc.stoppedNow") : "";
      const net = netMin(m, c.stoppageMinutes);
      return c.stoppageMinutes > 0 ? t("prd.jc.minutesNet", { n: formatNumber(net ?? 0), stop: formatNumber(c.stoppageMinutes) }) : t("prd.jc.minutes", { n: formatNumber(m) });
    }, mobile: "hide" },
    { key: "status", header: t("prd.jc.col.status"), cell: (c) => <StatusPill tone={CARD_TONE[c.status]}>{t(`prd.jc.s.${c.status}` as CopyKey)}</StatusPill> },
    {
      key: "act", header: t("prd.req.col.action"),
      cell: (c) => {
        const a = cardActions(c.status, canManage, c.openStoppageId);
        return (
          <div class="prd-toolbar">
            {a.start ? <Button size="sm" onClick={() => setDlg({ kind: "start", card: c })}>{t("prd.jc.start")}</Button> : null}
            {a.stop ? <Button size="sm" variant="secondary" onClick={() => setDlg({ kind: "stop", card: c })}>{t("prd.jc.stop")}</Button> : null}
            {a.resume ? <Button size="sm" onClick={() => void resume(c)}>{t("prd.jc.resume")}</Button> : null}
            {a.finish ? <Button size="sm" onClick={() => setDlg({ kind: "finish", card: c })}>{t("prd.jc.finish")}</Button> : null}
            {a.cancel ? <Button size="sm" variant="secondary" onClick={() => setDlg({ kind: "cancel", card: c })}>{t("prd.jc.cancel")}</Button> : null}
            {canHandover(c) ? <Button size="sm" onClick={() => setDlg({ kind: "handover", card: c })}>{t("prd.jc.handover")}</Button> : null}
          </div>
        );
      },
    },
  ];
  return (
    <>
      <p class="prd-muted">{t("prd.jc.sub")}</p>
      <div class="prd-toolbar">
        <Select aria-label={t("prd.ex.order")} value={orderId} options={[{ value: "", label: t("prd.jc.allOrders") }, ...orders.map((o) => ({ value: String(o.id), label: `${o.orderNumber} | ${o.productName}` }))]} onChange={(e) => setOrderId(val(e))} />
        <Select aria-label={t("prd.jc.col.status")} value={status} options={[{ value: "", label: t("prd.jc.allStatus") }, ...(["assigned", "running", "done", "cancelled"] as const).map((s) => ({ value: s, label: t(`prd.jc.s.${s}` as CopyKey) }))]} onChange={(e) => setStatus(val(e))} />
        {canManage ? <Button icon={Plus} onClick={() => setDlg({ kind: "assign" })}>{t("prd.jc.assign")}</Button> : null}
        {canManage ? <Button variant="secondary" onClick={() => setDlg({ kind: "workers" })}>{t("prd.jc.workers")}</Button> : null}
      </div>
      {q.error ? <InlineAlert tone="danger" title={t("prd.err")}>{q.error.message}</InlineAlert> : null}
      <DataTable columns={columns} rows={rows} rowKey={(c) => c.id} caption={t("prd.jc.caption")} loading={q.loading} empty={<EmptyState title={t("prd.jc.empty")} compact />} />
      {dlg?.kind === "assign" ? <AssignDialog orders={orders} defaultOrder={orderId} onClose={() => setDlg(null)} onDone={done} /> : null}
      {dlg?.kind === "workers" ? <WorkersDialog onClose={() => setDlg(null)} /> : null}
      {dlg?.kind === "handover" ? <HandoverDialog card={dlg.card} canVoid={canManage} onClose={() => setDlg(null)} onDone={done} /> : null}
      {dlg?.kind === "start" ? <StartDialog card={dlg.card} onClose={() => setDlg(null)} onDone={done} /> : null}
      {dlg?.kind === "finish" ? <FinishDialog card={dlg.card} onClose={() => setDlg(null)} onDone={done} /> : null}
      {dlg?.kind === "stop" ? <StopDialog card={dlg.card} onClose={() => setDlg(null)} onDone={done} /> : null}
      {dlg?.kind === "cancel" ? <CancelDialog card={dlg.card} onClose={() => setDlg(null)} onDone={done} /> : null}
    </>
  );
}

function AssignDialog({ orders, defaultOrder, onClose, onDone }: { orders: { id: number; orderNumber: string; productName: string }[]; defaultOrder: string; onClose: () => void; onDone: () => Promise<void> }) {
  const act = useAct();
  const [orderId, setOrderId] = useState(defaultOrder);
  const [f, setF] = useState<AssignForm>({ batchId: "", operationNo: "", operationName: "", machineId: "", workerId: "", shiftCode: "", plannedQty: "" });
  const look = useQuery((signal) => (orderId ? api.get<Lookups>(`/job-cards/lookups?orderId=${orderId}`, { signal }) : Promise.resolve(null)), [orderId]);
  const L = look.data && "machines" in look.data ? look.data : null;
  const hasRouting = !!L?.operations.length;
  const err = assignError(f, hasRouting);
  const machine = L?.machines.find((m) => String(m.id) === f.machineId);
  const issue = machine && L ? machineIssue(machine, L.today) : null;
  const pickOp = (no: string) => {
    const op = L?.operations.find((o) => String(o.operationNo) === no);
    setF({ ...f, operationNo: no, ...(op?.machineId ? { machineId: String(op.machineId) } : {}) });
  };
  const save = async () => {
    const ok = await act.run(async () => { await api.post<unknown>("/job-cards", assignPayload(f, hasRouting)); return true; }, t("prd.jc.assigned"));
    if (ok) await onDone();
  };
  const set = (k: keyof AssignForm) => (e: Event) => setF({ ...f, [k]: val(e) });
  return (
    <Dialog open onClose={onClose} title={t("prd.jc.assign")} footer={<><Button variant="ghost" onClick={onClose}>{t("common.cancel")}</Button><Button loading={act.busy} disabled={err !== null} onClick={() => void save()}>{t("prd.jc.assignSave")}</Button></>}>
      <div class="prd-form">
        <Field label={t("prd.ex.order")} required><Select aria-label={t("prd.ex.order")} value={orderId} options={[{ value: "", label: t("prd.ex.orderPick") }, ...orders.map((o) => ({ value: String(o.id), label: `${o.orderNumber} | ${o.productName}` }))]} onChange={(e) => { setOrderId(val(e)); setF({ ...f, batchId: "", operationNo: "" }); }} /></Field>
        {L ? (
          <>
            <Field label={t("prd.ex.col.batch")} required><Select aria-label={t("prd.ex.col.batch")} value={f.batchId} options={[{ value: "", label: t("prd.jc.pick") }, ...L.batches.map((b) => ({ value: String(b.id), label: b.batchNumber }))]} onChange={set("batchId")} /></Field>
            {hasRouting ? (
              <Field label={t("prd.jc.col.op")} required><Select aria-label={t("prd.jc.col.op")} value={f.operationNo} options={[{ value: "", label: t("prd.jc.pick") }, ...L.operations.map((o) => ({ value: String(o.operationNo), label: `${o.operationNo} · ${o.name}` }))]} onChange={(e) => pickOp(val(e))} /></Field>
            ) : (
              <>
                <Field label={t("prd.jc.opNo")} required><Input inputMode="numeric" value={f.operationNo} onInput={set("operationNo")} /></Field>
                <Field label={t("prd.jc.opName")} required><Input value={f.operationName} onInput={set("operationName")} /></Field>
              </>
            )}
            <Field label={t("prd.jc.col.machine")} required><Select aria-label={t("prd.jc.col.machine")} value={f.machineId} options={[{ value: "", label: t("prd.jc.pick") }, ...L.machines.map((m) => ({ value: String(m.id), label: `${m.code} ${m.name}` }))]} onChange={set("machineId")} /></Field>
            {issue ? <InlineAlert tone="warn">{t(`prd.jc.issue.${issue}` as CopyKey)}</InlineAlert> : null}
            <Field label={t("prd.jc.col.worker")} required><Select aria-label={t("prd.jc.col.worker")} value={f.workerId} options={[{ value: "", label: t("prd.jc.pick") }, ...L.workers.map((w) => ({ value: String(w.id), label: `${w.code} ${w.name}` }))]} onChange={set("workerId")} /></Field>
            {!L.workers.length ? <InlineAlert tone="info">{t("prd.jc.noWorkers")}</InlineAlert> : null}
            <Field label={t("prd.jc.planned")} required><Input inputMode="decimal" value={f.plannedQty} onInput={set("plannedQty")} /></Field>
            <Field label={t("prd.jc.shift")}><Input value={f.shiftCode} onInput={set("shiftCode")} /></Field>
          </>
        ) : null}
      </div>
    </Dialog>
  );
}

export function StartDialog({ card, onClose, onDone }: { card: JobCard; onClose: () => void; onDone: () => Promise<void> }) {
  const act = useAct();
  const [checked, setChecked] = useState(false);
  const save = async () => {
    const ok = await act.run(async () => { await api.patch<unknown>(`/job-cards/${card.id}/start`, { toolsChecked: true }); return true; }, t("prd.jc.started"));
    if (ok) await onDone();
  };
  return (
    <Dialog open onClose={onClose} title={t("prd.jc.startTitle", { no: card.cardNumber })} footer={<><Button variant="ghost" onClick={onClose}>{t("common.cancel")}</Button><Button loading={act.busy} disabled={!checked} onClick={() => void save()}>{t("prd.jc.start")}</Button></>}>
      <div class="prd-form">
        <p>{t("prd.jc.startSummary", { machine: `${card.machineCode} ${card.machineName}`, worker: card.workerName, qty: fmt(card.plannedQty) })}</p>
        <label><input type="checkbox" checked={checked} onChange={() => setChecked(!checked)} /> {t("prd.jc.toolsChecked")}</label>
        <InlineAlert tone="info">{t("prd.jc.startGateHint")}</InlineAlert>
      </div>
    </Dialog>
  );
}

export function FinishDialog({ card, onClose, onDone, reasonsUrl }: { card: JobCard; onClose: () => void; onDone: () => Promise<void>; reasonsUrl?: string }) {
  const act = useAct();
  const reasons = useScrapReasons(reasonsUrl);
  const [f, setF] = useState({ goodQty: "", scrapQty: "", reworkQty: "", scrapReasonCode: "" });
  const err = finishError(f);
  const set = (k: "goodQty" | "scrapQty" | "reworkQty") => (e: Event) => setF({ ...f, [k]: val(e) });
  const save = async () => {
    const ok = await act.run(async () => { await api.patch<unknown>(`/job-cards/${card.id}/finish`, finishPayload(f)); return true; }, t("prd.jc.finished"));
    if (ok) await onDone();
  };
  return (
    <Dialog open onClose={onClose} title={t("prd.jc.finishTitle", { no: card.cardNumber })} footer={<><Button variant="ghost" onClick={onClose}>{t("common.cancel")}</Button><Button loading={act.busy} disabled={err !== null} onClick={() => void save()}>{t("prd.jc.finishSave")}</Button></>}>
      <div class="prd-form">
        <p class="prd-muted">{t("prd.jc.finishHint", { qty: fmt(card.plannedQty) })}</p>
        <Field label={t("prd.ex.cf.good")}><Input inputMode="decimal" value={f.goodQty} onInput={set("goodQty")} /></Field>
        <Field label={t("prd.ex.cf.scrap")}><Input inputMode="decimal" value={f.scrapQty} onInput={set("scrapQty")} /></Field>
        {Number(f.scrapQty) > 0 ? <ScrapReasonSelect value={f.scrapReasonCode} list={reasons.list} onChange={(v) => setF({ ...f, scrapReasonCode: v })} /> : null}
        <Field label={t("prd.ex.cf.rework")}><Input inputMode="decimal" value={f.reworkQty} onInput={set("reworkQty")} /></Field>
        {err === "qty" ? <InlineAlert tone="warn">{t("prd.jc.err.qty")}</InlineAlert> : null}
        {err === "empty" && (f.goodQty || f.scrapQty || f.reworkQty) ? <InlineAlert tone="warn">{t("prd.ex.cf.empty")}</InlineAlert> : null}
      </div>
    </Dialog>
  );
}

export function StopDialog({ card, onClose, onDone }: { card: JobCard; onClose: () => void; onDone: () => Promise<void> }) {
  const act = useAct();
  const [reason, setReason] = useState("");
  const [notes, setNotes] = useState("");
  const save = async () => {
    const ok = await act.run(async () => { await api.post<unknown>(`/job-cards/${card.id}/stoppage`, { reasonCode: reason, ...(notes.trim() ? { notes: notes.trim() } : {}) }); return true; }, t("prd.jc.stopped"));
    if (ok) await onDone();
  };
  return (
    <Dialog open onClose={onClose} title={t("prd.jc.stopTitle", { no: card.cardNumber })} footer={<><Button variant="ghost" onClick={onClose}>{t("common.cancel")}</Button><Button loading={act.busy} disabled={!reason} onClick={() => void save()}>{t("prd.jc.stop")}</Button></>}>
      <div class="prd-form">
        <Field label={t("prd.ex.dt.reason")} required><Select aria-label={t("prd.ex.dt.reason")} value={reason} options={[{ value: "", label: t("prd.ex.dt.reasonPick") }, ...DOWNTIME_REASONS.map((r) => ({ value: r, label: t(`prd.ex.dt.reason.${r}` as CopyKey) }))]} onChange={(e) => setReason(val(e))} /></Field>
        <Field label={t("prd.jc.stopNotes")}><Input value={notes} maxLength={500} onInput={(e) => setNotes(val(e))} /></Field>
        <InlineAlert tone="info">{t("prd.jc.stopHint")}</InlineAlert>
      </div>
    </Dialog>
  );
}

function CancelDialog({ card, onClose, onDone }: { card: JobCard; onClose: () => void; onDone: () => Promise<void> }) {
  const act = useAct();
  const [reason, setReason] = useState("");
  const save = async () => {
    const ok = await act.run(async () => { await api.patch<unknown>(`/job-cards/${card.id}/cancel`, { reason: reason.trim() }); return true; }, t("prd.jc.cancelled"));
    if (ok) await onDone();
  };
  return (
    <Dialog open onClose={onClose} title={t("prd.jc.cancelTitle", { no: card.cardNumber })} footer={<><Button variant="ghost" onClick={onClose}>{t("common.cancel")}</Button><Button loading={act.busy} disabled={reason.trim().length < 3} onClick={() => void save()}>{t("prd.jc.cancel")}</Button></>}>
      <div class="prd-form"><Field label={t("prd.jc.cancelReason")} required><Input value={reason} maxLength={300} onInput={(e) => setReason(val(e))} /></Field></div>
    </Dialog>
  );
}

function WorkersDialog({ onClose }: { onClose: () => void }) {
  const act = useAct();
  const list = useQuery((signal) => api.get<WorkerRow[]>("/factory-workers", { signal }), []);
  const rows = Array.isArray(list.data) ? list.data : [];
  const [f, setF] = useState({ code: "", name: "", userId: "" });
  const valid = f.code.trim().length > 0 && f.name.trim().length >= 2 && (f.userId.trim() === "" || /^\d+$/.test(f.userId.trim()));
  const add = async () => {
    const ok = await act.run(async () => { await api.post<unknown>("/factory-workers", { code: f.code.trim(), name: f.name.trim(), ...(f.userId.trim() ? { userId: Number(f.userId) } : {}) }); return true; }, t("prd.jc.w.added"));
    if (ok) { setF({ code: "", name: "", userId: "" }); await list.refetch(); }
  };
  const toggle = async (w: WorkerRow) => {
    const ok = await act.run(async () => { await api.patch<unknown>(`/factory-workers/${w.id}`, { active: !w.active }); return true; }, t("prd.scrap.saved"));
    if (ok) await list.refetch();
  };
  return (
    <Dialog open onClose={onClose} title={t("prd.jc.workers")} footer={<Button variant="ghost" onClick={onClose}>{t("common.close")}</Button>}>
      <div class="prd-form">
        <InlineAlert tone="info">{t("prd.jc.w.hint")}</InlineAlert>
        <ul class="prd-scrap-reasons">
          {rows.map((w) => (
            <li key={w.id}>
              <span>{w.code} · {w.name}{w.userId ? <small> {t("prd.jc.w.linked")}</small> : null}</span>
              <Button size="sm" variant="secondary" disabled={act.busy} onClick={() => void toggle(w)}>{w.active ? t("prd.scrap.disable") : t("prd.scrap.enable")}</Button>
            </li>
          ))}
        </ul>
        <Field label={t("prd.jc.w.code")} required><Input dir="ltr" value={f.code} maxLength={20} onInput={(e) => setF({ ...f, code: val(e) })} /></Field>
        <Field label={t("prd.jc.w.name")} required><Input value={f.name} maxLength={80} onInput={(e) => setF({ ...f, name: val(e) })} /></Field>
        <Field label={t("prd.jc.w.userId")} hint={t("prd.jc.w.userIdHint")}><Input dir="ltr" inputMode="numeric" value={f.userId} onInput={(e) => setF({ ...f, userId: val(e) })} /></Field>
        <Button loading={act.busy} disabled={!valid} onClick={() => void add()}>{t("prd.jc.w.add")}</Button>
      </div>
    </Dialog>
  );
}
