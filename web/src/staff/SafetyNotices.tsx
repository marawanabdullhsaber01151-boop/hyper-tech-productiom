import "../copy/safety";
import { useEffect, useState } from "preact/hooks";
import { useAct } from "../admin/act";
import { api } from "../admin/api";
import { staffUser } from "../admin/session";
import { useQuery } from "../api/hooks";
import { navigate } from "../app/router";
import { t, type CopyKey } from "../copy";
import { Button, DataTable, Dialog, EmptyState, Field, InlineAlert, Input, Select, StatusPill, Textarea, type Column } from "../design/components";
import { formatDateTime } from "../lib/format";
import {
  KIND_TONE, NOTICE_KINDS, STATE_TONE, STATUS_TONE, joinList, mergeNotices, needsManualCalls, noticeFormError,
  type ManualOrder, type NoticeDetail, type NoticeKind, type NoticePage, type NoticeSummary, type Preview, type RecipientRow,
} from "./safetyNoticesCore";
import { SAFETY_MANAGE_PAGE_ROLES } from "./staffRoles";
import "./SafetyNotices.css";

const val = (e: Event) => (e.target as HTMLInputElement).value;
const canManage = (role: string) => (SAFETY_MANAGE_PAGE_ROLES as readonly string[]).includes(role);

function manualLine(m: ManualOrder): string {
  return t("saf.pv.manualRow", { order: m.orderNumber, name: m.customerName ?? t("saf.pv.manualUnknown"), phone: m.customerPhone ?? "" }).trim();
}

/** معاينة المتأثرين: عملاء البوابة، واليدوي، والمحجوز في المصنع. بتتكرر في الإنشاء والتفاصيل. */
function PreviewView({ p }: { p: Preview }) {
  return (
    <div class="saf-pv">
      <p class="saf-muted">{t("saf.pv.summary", { c: String(p.companies.length), m: String(p.manual.length), h: String(p.held.length) })}</p>
      {p.companies.length ? (
        <div class="saf-section">
          <h3>{t("saf.pv.companies")}</h3>
          <ul class="saf-list">{p.companies.map((c) => <li key={c.companyId}>{t("saf.pv.company", { name: c.company, orders: joinList(c.orderNumbers) })}</li>)}</ul>
        </div>
      ) : null}
      {p.manual.length ? (
        <div class="saf-section">
          <h3>{t("saf.pv.manual")}</h3>
          <ul class="saf-list">{p.manual.map((m) => <li key={m.orderNumber}>{manualLine(m)}</li>)}</ul>
        </div>
      ) : null}
      {p.held.length ? <InlineAlert tone="warn">{t("saf.pv.held", { orders: joinList(p.held) })}</InlineAlert> : null}
    </div>
  );
}

function NewNoticeDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (id: number) => void }) {
  const act = useAct();
  const [lot, setLot] = useState("");
  const [kind, setKind] = useState<NoticeKind>("recall");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [action, setAction] = useState("");
  const [hours, setHours] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [missing, setMissing] = useState(false);
  const problem = noticeFormError({ lot, title, body, action, hours });
  const looked = async () => {
    setMissing(false);
    const p = await act.run(() => api.get<Preview>(`/safety-notices/affected?lot=${encodeURIComponent(lot.trim())}`));
    if (!p) return;
    setPreview(p.totalOrders > 0 ? p : null);
    setMissing(p.totalOrders === 0);
  };
  const save = async () => {
    const r = await act.run(() => api.post<{ id: number }>("/safety-notices", { lot: lot.trim(), kind, title, body, actionRequired: action, ackHours: hours.trim() === "" ? undefined : Number(hours) }), t("saf.form.saved"));
    if (r) onCreated(r.id);
  };
  return (
    <Dialog open onClose={onClose} title={t("saf.form.title")} footer={<><Button variant="ghost" onClick={onClose}>{t("saf.cancel")}</Button><Button loading={act.busy} disabled={problem !== null || preview === null} onClick={() => void save()}>{t("saf.form.save")}</Button></>}>
      <div class="prd-form">
        <Field label={t("saf.form.lot")} required hint={t("saf.form.lotHint")} error={lot && problem === "lot" ? t("saf.form.bad.lot") : undefined}>
          <Input value={lot} onInput={(e) => { setLot(val(e)); setPreview(null); setMissing(false); }} />
        </Field>
        <div><Button variant="secondary" loading={act.busy} disabled={!lot.trim() || lot.trim().length > 80} onClick={() => void looked()}>{t("saf.form.preview")}</Button></div>
        {missing ? <InlineAlert tone="warn">{t("saf.pv.none")}</InlineAlert> : null}
        {preview ? <PreviewView p={preview} /> : <p class="saf-muted">{t("saf.form.needPreview")}</p>}
        <Field label={t("saf.form.kind")}><Select value={kind} options={NOTICE_KINDS.map((k) => ({ value: k, label: t(`saf.kind.${k}` as CopyKey) }))} onChange={(e) => setKind(val(e) as NoticeKind)} /></Field>
        <Field label={t("saf.form.subject")} required error={title && problem === "title" ? t("saf.form.bad.title") : undefined}><Input maxLength={150} value={title} onInput={(e) => setTitle(val(e))} /></Field>
        <Field label={t("saf.form.body")} required error={body && problem === "body" ? t("saf.form.bad.body") : undefined}><Textarea rows={4} maxLength={2000} value={body} onInput={(e) => setBody(val(e))} /></Field>
        <Field label={t("saf.form.action")} error={problem === "action" ? t("saf.form.bad.action") : undefined}><Textarea rows={2} maxLength={500} value={action} onInput={(e) => setAction(val(e))} /></Field>
        <Field label={t("saf.form.hours")} hint={t("saf.form.hoursHint")} error={problem === "hours" ? t("saf.form.bad.hours") : undefined}><Input inputMode="numeric" value={hours} onInput={(e) => setHours(val(e))} /></Field>
      </div>
    </Dialog>
  );
}

function CloseDialog({ id, onClose, onDone }: { id: number; onClose: () => void; onDone: () => void | Promise<void> }) {
  const act = useAct();
  const [note, setNote] = useState("");
  const save = async () => {
    const r = await act.run(() => api.post<unknown>(`/safety-notices/${id}/close`, { note: note.trim() }), t("saf.close.done"));
    if (r !== undefined) await onDone();
  };
  return (
    <Dialog open onClose={onClose} title={t("saf.close.title")} footer={<><Button variant="ghost" onClick={onClose}>{t("saf.cancel")}</Button><Button loading={act.busy} disabled={note.trim().length < 3} onClick={() => void save()}>{t("saf.close.confirm")}</Button></>}>
      <Field label={t("saf.close.reason")} required hint={t("saf.close.hint")}><Textarea rows={3} maxLength={500} value={note} onInput={(e) => setNote(val(e))} /></Field>
    </Dialog>
  );
}

function SendDialog({ id, companies, onClose, onDone }: { id: number; companies: number; onClose: () => void; onDone: () => void | Promise<void> }) {
  const act = useAct();
  const send = async () => {
    const r = await act.run(() => api.post<unknown>(`/safety-notices/${id}/send`, {}), t("saf.send.done"));
    if (r !== undefined) await onDone();
  };
  return (
    <Dialog open onClose={onClose} title={t("saf.send.title")} footer={<><Button variant="ghost" onClick={onClose}>{t("saf.cancel")}</Button><Button loading={act.busy} onClick={() => void send()}>{t("saf.send.confirm")}</Button></>}>
      {companies > 0 ? <p>{t("saf.send.text", { c: String(companies) })}</p> : <InlineAlert tone="warn">{t("saf.send.noTargets")}</InlineAlert>}
    </Dialog>
  );
}

function DetailDialog({ id, manage, onClose, onChanged }: { id: number; manage: boolean; onClose: () => void; onChanged: () => void | Promise<void> }) {
  const act = useAct();
  const q = useQuery((signal) => api.get<NoticeDetail>(`/safety-notices/${id}`, { signal }), [id]);
  const d = q.data;
  const draft = d?.status === "draft";
  const live = useQuery((signal) => (d && draft && manage ? api.get<Preview>(`/safety-notices/affected?lot=${encodeURIComponent(d.lot)}`, { signal }) : Promise.resolve(null)), [d?.lot, d?.status]);
  const [closing, setClosing] = useState(false);
  const [sending, setSending] = useState(false);
  const refreshed = async () => {
    setClosing(false);
    setSending(false);
    await q.refetch();
    await onChanged();
  };
  const removeDraft = async () => {
    const r = await act.run(async () => { await api.delete(`/safety-notices/${id}`); return true; }, t("saf.delete.done"));
    if (r) { await onChanged(); onClose(); }
  };
  const columns: Column<RecipientRow>[] = [
    { key: "company", header: t("saf.d.col.company"), mobile: "title", cell: (r) => <strong>{r.company}</strong> },
    { key: "orders", header: t("saf.d.col.orders"), cell: (r) => joinList(r.orderNumbers) },
    { key: "state", header: t("saf.d.col.state"), cell: (r) => <StatusPill tone={STATE_TONE[r.state]}>{t(`saf.state.${r.state}` as CopyKey)}</StatusPill> },
    { key: "due", header: t("saf.d.col.due"), cell: (r) => <time dateTime={r.ackDueAt}>{formatDateTime(r.ackDueAt)}</time> },
    {
      key: "ack",
      header: t("saf.d.col.ack"),
      cell: (r) => (r.ackedAt ? (r.ackedBy ? t("saf.d.ackBy", { when: formatDateTime(r.ackedAt), who: r.ackedBy }) : t("saf.d.ackAt", { when: formatDateTime(r.ackedAt) })) : "—"),
    },
  ];
  return (
    <>
      <Dialog open onClose={onClose} title={t("saf.d.title", { lot: d?.lot ?? "" })} footer={<Button variant="ghost" onClick={onClose}>{t("saf.back")}</Button>}>
        {q.error ? <InlineAlert tone="danger" title={t("saf.loadFail")}><Button size="sm" variant="secondary" onClick={() => void q.refetch()}>{t("saf.retry")}</Button></InlineAlert> : null}
        {d ? (
          <div class="saf-section">
            <div class="saf-meta">
              <StatusPill tone={KIND_TONE[d.kind]}>{t(`saf.kind.${d.kind}` as CopyKey)}</StatusPill>
              <StatusPill tone={STATUS_TONE[d.status]}>{t(`saf.status.${d.status}` as CopyKey)}</StatusPill>
              <span class="saf-muted">{t("saf.d.hours", { h: String(d.ackHours) })}</span>
            </div>
            <h3>{d.title}</h3>
            <p class="saf-body">{d.body}</p>
            {d.actionRequired ? <><h3>{t("saf.d.action")}</h3><p class="saf-body">{d.actionRequired}</p></> : null}
            {d.held.length ? <InlineAlert tone="warn">{t("saf.d.heldWarn", { orders: joinList(d.held) })}</InlineAlert> : null}
            {d.status !== "draft" && d.unnotified.length ? <InlineAlert tone="warn">{t("saf.d.unnotified", { n: String(d.unnotified.length) })}</InlineAlert> : null}
            {d.closedAt ? <p class="saf-muted">{t("saf.d.closedAt", { when: formatDateTime(d.closedAt), note: d.closeNote ?? "" })}</p> : null}
            {draft && live.data ? <PreviewView p={live.data} /> : null}
            {!draft ? (
              <>
                <h3>{t("saf.d.recipients")}</h3>
                <DataTable columns={columns} rows={d.recipients} rowKey={(r) => r.companyId} caption={t("saf.d.recipients")} empty={<EmptyState title={t("saf.d.noRecipients")} />} />
              </>
            ) : null}
            {needsManualCalls(d) ? (
              <div class="saf-section">
                <h3>{t("saf.d.manual")}</h3>
                <ul class="saf-list">{d.manual.map((m) => <li key={m.orderNumber}>{manualLine(m)}</li>)}</ul>
              </div>
            ) : null}
            <div class="saf-actions">
              {manage && draft ? <Button onClick={() => setSending(true)}>{t("saf.send")}</Button> : null}
              {manage && draft ? <Button variant="ghost" loading={act.busy} onClick={() => void removeDraft()}>{t("saf.delete")}</Button> : null}
              {manage && d.status === "sent" ? <Button variant="secondary" onClick={() => setClosing(true)}>{t("saf.close")}</Button> : null}
              {d.status === "sent" && d.recipients.some((r) => r.taskId !== null) ? <Button size="sm" variant="ghost" onClick={() => navigate("/staff/tasks")}>{t("saf.d.tasks")}</Button> : null}
            </div>
          </div>
        ) : q.loading ? <p class="saf-muted">…</p> : null}
      </Dialog>
      {sending ? <SendDialog id={id} companies={live.data?.companies.length ?? 0} onClose={() => setSending(false)} onDone={refreshed} /> : null}
      {closing ? <CloseDialog id={id} onClose={() => setClosing(false)} onDone={refreshed} /> : null}
    </>
  );
}

/** إشعارات السلامة وتتبّع الدفعة: قايمة الإشعارات ومتابعة إقرار كل عميل. الإدارة بتنشئ وتبعت وتقفل، ومدير المبيعات بيتابع. */
export function SafetyNotices() {
  const role = staffUser()?.role ?? "";
  const manage = canManage(role);
  const act = useAct();
  const first = useQuery((signal) => api.get<NoticePage>("/safety-notices", { signal }), []);
  const [extra, setExtra] = useState<NoticeSummary[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);
  useEffect(() => {
    setExtra([]);
    setNext(first.data?.next ?? null);
  }, [first.data]);
  const more = async () => {
    if (!next) return;
    const page = await act.run(() => api.get<NoticePage>(`/safety-notices?before=${next}`));
    if (!page) return;
    setExtra((cur) => mergeNotices(cur, page.items));
    setNext(page.next);
  };
  const rows = mergeNotices(first.data?.items ?? [], extra);
  const columns: Column<NoticeSummary>[] = [
    { key: "lot", header: t("saf.col.lot"), mobile: "title", cell: (r) => <strong>{r.lot}</strong> },
    { key: "kind", header: t("saf.col.kind"), cell: (r) => <StatusPill tone={KIND_TONE[r.kind]}>{t(`saf.kind.${r.kind}` as CopyKey)}</StatusPill> },
    { key: "title", header: t("saf.col.title"), cell: (r) => r.title },
    { key: "status", header: t("saf.col.status"), cell: (r) => <StatusPill tone={STATUS_TONE[r.status]}>{t(`saf.status.${r.status}` as CopyKey)}</StatusPill> },
    {
      key: "progress",
      header: t("saf.col.progress"),
      cell: (r) => (r.total === 0 ? t("saf.progress.none") : (
        <div class="saf-progress">
          <span>{t("saf.progress", { a: String(r.acknowledged), t: String(r.total) })}</span>
          {r.overdue ? <StatusPill tone="danger">{t("saf.overdue", { n: String(r.overdue) })}</StatusPill> : null}
        </div>
      )),
    },
    { key: "sent", header: t("saf.col.sent"), cell: (r) => (r.sentAt ? <time dateTime={r.sentAt}>{formatDateTime(r.sentAt)}</time> : "—") },
    { key: "open", header: "", cell: (r) => <Button size="sm" variant="ghost" onClick={() => setOpenId(r.id)}>{t("saf.details")}</Button> },
  ];
  return (
    <div class="ad-page">
      <h1 class="ad-title">{t("saf.title")}</h1>
      <p class="st-login__sub">{t("saf.sub")}</p>
      <div class="saf-actions">
        {manage ? <Button onClick={() => setCreating(true)}>{t("saf.new")}</Button> : null}
        <Button variant="ghost" onClick={() => void first.refetch()}>{t("saf.refresh")}</Button>
      </div>
      {first.error ? <InlineAlert tone="warn" title={t("saf.loadFail")}><Button size="sm" variant="secondary" onClick={() => void first.refetch()}>{t("saf.retry")}</Button></InlineAlert> : null}
      <DataTable columns={columns} rows={rows} rowKey={(r) => r.id} caption={t("saf.title")} loading={first.loading} empty={<EmptyState title={t("saf.empty")} />} />
      {next ? <div><Button variant="secondary" loading={act.busy} onClick={() => void more()}>{t("saf.more")}</Button></div> : null}
      {creating ? <NewNoticeDialog onClose={() => setCreating(false)} onCreated={(id) => { setCreating(false); void first.refetch(); setOpenId(id); }} /> : null}
      {openId !== null ? <DetailDialog id={openId} manage={manage} onClose={() => setOpenId(null)} onChanged={() => first.refetch()} /> : null}
    </div>
  );
}
