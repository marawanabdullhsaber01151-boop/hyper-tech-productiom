import "../copy/warehouses";
import { useMemo, useState } from "preact/hooks";
import { api } from "../admin/api";
import { useAct } from "../admin/act";
import { useQuery } from "../api/hooks";
import { t, type CopyKey } from "../copy";
import { Button, DataTable, Dialog, EmptyState, Field, InlineAlert, Input, Select, StatusPill, Tabs, Textarea, type Column } from "../design/components";
import { Plus } from "../design/icons";
import { formatDateTime, formatNumber } from "../lib/format";
import { draftProblem, n3, reasonOk, recvProblem, routeOk, TR_TONE, type DraftLine, type RecvDraft, type TrDetail, type TrRow } from "./transfersWhCore";
import type { WhItem, WhKind, WhStockRow } from "./warehousesCore";
import "./Stock.css";
import "./Warehouses.css";

interface ListDto { canAct: boolean; items: TrRow[] }
interface WhListDto { items: WhItem[] }
interface StockDto { rows: WhStockRow[] }
const refreshNav = () => window.dispatchEvent(new Event("hyper:nav-refresh"));
const text = (e: Event) => (e.currentTarget as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement).value;
const PROBLEM_KEY = { from: "wt.p.from", to: "wt.p.to", same: "wt.p.same", empty: "wt.p.empty", qty: "wt.p.qty", dup: "wt.p.dup", over: "wt.p.over" } as const;

function NewDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const act = useAct();
  const whs = useQuery((signal) => api.get<WhListDto>("/warehouses", { signal }), []);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [lines, setLines] = useState<DraftLine[]>([{ itemId: "", qty: "" }]);
  const [notes, setNotes] = useState("");
  const [tried, setTried] = useState(false);
  const all = (whs.data?.items ?? []).filter((w) => w.active);
  const fromW = all.find((w) => String(w.id) === from);
  const toW = all.find((w) => String(w.id) === to);
  const stock = useQuery<StockDto | undefined>((signal) => (from ? api.get<StockDto>("/warehouses/stock", { signal, query: { warehouseId: Number(from) } }) : Promise.resolve(undefined)), [from]);
  const rows = stock.data?.rows ?? [];
  const avail = useMemo(() => new Map(rows.map((r) => [r.itemId, n3(n3(r.qty) - n3(r.reserved))] as const)), [rows]);
  const routeBad = fromW && toW && !routeOk(fromW.kind as WhKind, toW.kind as WhKind);
  const problem = draftProblem(from ? Number(from) : null, to ? Number(to) : null, lines, avail);
  const setLine = (i: number, patch: Partial<DraftLine>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const send = async () => {
    setTried(true);
    if (problem || routeBad) return;
    const r = await act.run(
      () => api.post<{ id: number; number: string }>("/warehouse-transfers", { fromWarehouseId: Number(from), toWarehouseId: Number(to), notes: notes.trim() || null, lines: lines.filter((l) => l.itemId !== "").map((l) => ({ itemId: Number(l.itemId), qty: n3(l.qty) })) }),
    );
    if (r) {
      refreshNav();
      onDone();
    }
  };
  const opts = (skip: string) => [{ value: "", label: t("wt.new.pick") }, ...all.filter((w) => String(w.id) !== skip).map((w) => ({ value: String(w.id), label: w.name }))];
  const err = tried ? (routeBad ? t("wt.p.route", { a: t(`wh.kind.${fromW!.kind}` as CopyKey), b: t(`wh.kind.${toW!.kind}` as CopyKey) }) : problem ? t(PROBLEM_KEY[problem] as CopyKey) : null) : null;
  return (
    <Dialog open size="lg" onClose={onClose} title={t("wt.new.title")} description={t("wt.new.hint")}
      footer={<><Button variant="ghost" onClick={onClose}>{t("wt.close")}</Button><Button loading={act.busy} onClick={() => void send()}>{t("wt.new.send")}</Button></>}>
      <div class="inv-form">
        {whs.error ? <InlineAlert tone="danger" title={t("wt.loadFail")}>{whs.error.message}</InlineAlert> : null}
        <Field label={t("wt.new.from")} required><Select value={from} options={opts(to)} onChange={(e) => { setFrom(text(e)); setLines([{ itemId: "", qty: "" }]); }} /></Field>
        <Field label={t("wt.new.to")} required><Select value={to} options={opts(from)} onChange={(e) => setTo(text(e))} /></Field>
        {lines.map((l, i) => (
          <div class="wt-line" key={i}>
            <Field label={t("wt.new.item")}>
              <Select value={l.itemId} options={[{ value: "", label: t("wt.new.pick") }, ...rows.map((r) => ({ value: String(r.itemId), label: `${r.itemName} — ${t("wt.new.avail", { n: formatNumber(avail.get(r.itemId) ?? 0) })}` }))]} onChange={(e) => setLine(i, { itemId: text(e) })} />
            </Field>
            <Field label={t("wt.new.qty")}><Input type="number" inputMode="decimal" min="0" value={l.qty} onInput={(e) => setLine(i, { qty: text(e) })} /></Field>
            {lines.length > 1 ? <Button size="sm" variant="ghost" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>{t("wt.new.removeLine")}</Button> : null}
          </div>
        ))}
        <div><Button size="sm" variant="secondary" icon={Plus} onClick={() => setLines((ls) => [...ls, { itemId: "", qty: "" }])}>{t("wt.new.addLine")}</Button></div>
        <Field label={t("wt.new.notes")}><Textarea rows={2} maxLength={300} value={notes} onInput={(e) => setNotes(text(e))} /></Field>
        {err ? <InlineAlert tone="warn" title={err}>{err}</InlineAlert> : null}
      </div>
    </Dialog>
  );
}

function DetailDialog({ id, onClose, onDone }: { id: number; onClose: () => void; onDone: () => void }) {
  const act = useAct();
  const q = useQuery((signal) => api.get<TrDetail>(`/warehouse-transfers/${id}`, { signal }), [id]);
  const d = q.data;
  const [recv, setRecv] = useState<Record<number, { received: string; reason: string }>>({});
  const [mode, setMode] = useState<"reject" | "cancel" | null>(null);
  const [why, setWhy] = useState("");
  const [tried, setTried] = useState(false);
  const drafts: RecvDraft[] = (d?.lines ?? []).map((l) => ({ lineId: l.id, received: recv[l.id]?.received ?? String(n3(l.qtySent)), reason: recv[l.id]?.reason ?? "" }));
  const setR = (lineId: number, patch: Partial<{ received: string; reason: string }>) => setRecv((r) => { const cur = drafts.find((x) => x.lineId === lineId)!; return { ...r, [lineId]: { received: patch.received ?? cur.received, reason: patch.reason ?? cur.reason } }; });
  const finish = (msg: string) => { refreshNav(); onDone(); return msg; };
  const receive = async () => {
    setTried(true);
    if (!d || recvProblem(d.lines, drafts)) return;
    const r = await act.run(() => api.post(`/warehouse-transfers/${id}/receive`, { lines: drafts.map((x) => ({ lineId: x.lineId, qtyReceived: n3(x.received), diffReason: x.reason.trim() || null })) }), t("wt.d.received.ok"));
    if (r !== undefined) finish("");
  };
  const closeWith = async () => {
    setTried(true);
    if (!mode || !reasonOk(why)) return;
    const r = await act.run(() => (mode === "reject" ? api.post(`/warehouse-transfers/${id}/reject`, { reason: why.trim() }) : api.post(`/warehouse-transfers/${id}/cancel`, { reason: why.trim() })), t(mode === "reject" ? "wt.d.rejected.ok" : "wt.d.cancelled.ok"));
    if (r !== undefined) finish("");
  };
  const rp = d && d.canReceive ? recvProblem(d.lines, drafts) : null;
  return (
    <Dialog open size="lg" onClose={onClose} title={t("wt.d.title", { n: d?.number ?? "" })} description={d ? t("wt.d.route", { a: d.fromName, b: d.toName }) : undefined}
      footer={
        <>
          <Button variant="ghost" onClick={mode ? () => { setMode(null); setWhy(""); setTried(false); } : onClose}>{t(mode ? "wt.d.back" : "wt.close")}</Button>
          {d && !mode && d.canReceive ? <Button loading={act.busy} onClick={() => void receive()}>{t("wt.d.receive")}</Button> : null}
          {d && !mode && d.canReceive ? <Button variant="danger" onClick={() => setMode("reject")}>{t("wt.d.reject")}</Button> : null}
          {d && !mode && d.canCancel ? <Button variant="secondary" onClick={() => setMode("cancel")}>{t("wt.d.cancel")}</Button> : null}
          {mode ? <Button variant="danger" loading={act.busy} onClick={() => void closeWith()}>{t(mode === "reject" ? "wt.d.confirmReject" : "wt.d.confirmCancel")}</Button> : null}
        </>
      }>
      {q.error ? <InlineAlert tone="danger" title={t("wt.loadFail")}>{q.error.message}</InlineAlert> : null}
      {d ? (
        <div class="inv-form">
          <div class="wh-pills">
            <StatusPill tone={TR_TONE[d.status]}>{t(`wt.status.${d.status}` as CopyKey)}</StatusPill>
            {d.hasDiff && d.status === "received" ? <StatusPill tone="warn">{t("wt.diff")}</StatusPill> : null}
          </div>
          {d.closeNote ? <p class="inv-muted">{t("wt.d.closeNote", { n: d.closeNote })}</p> : null}
          {d.status === "sent" && !d.canReceive ? <p class="inv-muted">{t("wt.d.selfNote")}</p> : null}
          {d.lines.map((l) => (
            <div class="wt-line" key={l.id}>
              <div><strong>{l.itemName}</strong><p class="wh-meta">{t("wt.d.sent")}: {formatNumber(n3(l.qtySent))} {l.unit ?? ""}{d.status !== "sent" ? ` • ${t("wt.d.received")}: ${formatNumber(n3(l.qtyReceived))}` : ""}{l.diffReason ? ` • ${l.diffReason}` : ""}</p></div>
              {d.canReceive && !mode ? (
                <>
                  <Field label={t("wt.d.received")}><Input type="number" inputMode="decimal" min="0" value={drafts.find((x) => x.lineId === l.id)!.received} onInput={(e) => setR(l.id, { received: text(e) })} /></Field>
                  {n3(drafts.find((x) => x.lineId === l.id)!.received) < n3(l.qtySent) ? (
                    <Field label={t("wt.d.reason")} hint={t("wt.d.reasonHint")}><Input value={drafts.find((x) => x.lineId === l.id)!.reason} onInput={(e) => setR(l.id, { reason: text(e) })} /></Field>
                  ) : null}
                </>
              ) : null}
            </div>
          ))}
          {tried && rp ? <InlineAlert tone="warn" title={t(rp === "over" ? "wt.d.over" : rp === "reason" ? "wt.d.needReason" : "wt.d.bad")}>{t(rp === "over" ? "wt.d.over" : rp === "reason" ? "wt.d.needReason" : "wt.d.bad")}</InlineAlert> : null}
          {mode ? (
            <Field label={t("wt.d.why")} hint={t("wt.d.why.hint")} error={tried && !reasonOk(why) ? t("wt.d.why.hint") : null}><Textarea rows={2} maxLength={300} value={why} onInput={(e) => setWhy(text(e))} /></Field>
          ) : null}
        </div>
      ) : null}
    </Dialog>
  );
}

/** صفحة التحويلات بين المخازن: «مستنية استلامي» و«الكل»، تحويل جديد، فتح تحويل للاستلام/الرفض/الإلغاء. */
export function WarehouseTransfers() {
  const q = useQuery((signal) => api.get<ListDto>("/warehouse-transfers", { signal }), []);
  const [tab, setTab] = useState("awaiting");
  const [open, setOpen] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const items = q.data?.items ?? [];
  const awaiting = items.filter((r) => r.awaitingMe);
  const done = () => { setOpen(null); setAdding(false); void q.refetch(); };
  const columns: Column<TrRow>[] = [
    { key: "no", header: t("wt.col.no"), cell: (r) => r.number ?? r.id, mobile: "title" },
    { key: "route", header: t("wt.col.route"), cell: (r) => `${r.fromName} ← ${r.toName}` },
    { key: "lines", header: t("wt.col.lines"), cell: (r) => formatNumber(r.lines), numeric: true, mobile: "hide" },
    { key: "by", header: t("wt.col.by"), cell: (r) => r.createdByName ?? "—", mobile: "hide" },
    { key: "when", header: t("wt.col.when"), cell: (r) => formatDateTime(r.createdAt), mobile: "hide" },
    { key: "status", header: t("wt.col.status"), cell: (r) => <><StatusPill tone={TR_TONE[r.status]}>{t(`wt.status.${r.status}` as CopyKey)}</StatusPill>{r.hasDiff && r.status === "received" ? <StatusPill tone="warn">{t("wt.diff")}</StatusPill> : null}</> },
    { key: "open", header: "", cell: (r) => <Button size="sm" variant="secondary" onClick={() => setOpen(r.id)}>{t("wt.open")}</Button> },
  ];
  const table = (rows: TrRow[]) => <DataTable columns={columns} rows={rows} rowKey={(r) => r.id} caption={t("wt.title")} loading={q.loading} empty={<EmptyState title={t("wt.empty")} compact />} />;
  return (
    <div class="ad-page">
      <h1 class="ad-title">{t("wt.title")}</h1>
      <p class="st-login__sub">{t("wt.sub")}</p>
      {q.error ? <InlineAlert tone="danger" title={t("wt.loadFail")} action={<Button size="sm" variant="secondary" onClick={() => void q.refetch()}>{t("wt.retry")}</Button>}>{q.error.message}</InlineAlert> : null}
      <div class="wh-bar">{q.data?.canAct ? <Button icon={Plus} onClick={() => setAdding(true)}>{t("wt.new")}</Button> : null}</div>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "awaiting", label: `${t("wt.tab.awaiting")} (${formatNumber(awaiting.length)})`, panel: table(awaiting) }, { id: "all", label: t("wt.tab.all"), panel: table(items) }]} />
      {adding ? <NewDialog onClose={() => setAdding(false)} onDone={done} /> : null}
      {open !== null ? <DetailDialog id={open} onClose={() => setOpen(null)} onDone={done} /> : null}
    </div>
  );
}
