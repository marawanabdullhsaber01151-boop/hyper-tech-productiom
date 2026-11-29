import "../copy/warehouses";
import { useMemo, useState } from "preact/hooks";
import { api } from "../admin/api";
import { useAct } from "../admin/act";
import { useQuery } from "../api/hooks";
import { t, type CopyKey } from "../copy";
import { Button, DataTable, Dialog, EmptyState, Field, InlineAlert, Input, Select, StatusPill, Tabs, Textarea, type Column } from "../design/components";
import { Plus } from "../design/icons";
import { formatDateTime, formatNumber } from "../lib/format";
import { ABC_ORDER, COUNT_TONE, diffOf, estimatedValue, n3, reasonOk, submitProblem, tally, type CountDetail, type CountRow, type Draft } from "./stockCountsCore";
import type { WhItem } from "./warehousesCore";
import "./Stock.css";
import "./Warehouses.css";

interface ListDto { canAct: boolean; canSeeValue: boolean; items: CountRow[] }
interface WhListDto { items: WhItem[] }
interface AbcDto { A: number; B: number; C: number; total: number }
const refreshNav = () => window.dispatchEvent(new Event("hyper:nav-refresh"));
const text = (e: Event) => (e.currentTarget as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement).value;
const PROBLEM_KEY = { uncounted: "sc.p.uncounted", bad: "sc.p.bad", reason: "sc.p.reason" } as const;

function NewDialog({ onClose, onDone }: { onClose: () => void; onDone: (id: number) => void }) {
  const act = useAct();
  const whs = useQuery((signal) => api.get<WhListDto>("/warehouses", { signal }), []);
  const [wh, setWh] = useState("");
  const [abc, setAbc] = useState("");
  const [notes, setNotes] = useState("");
  const [tried, setTried] = useState(false);
  const abcQ = useQuery<AbcDto | undefined>((signal) => (wh ? api.get<AbcDto>("/stock-counts/abc", { signal, query: { warehouseId: Number(wh) } }) : Promise.resolve(undefined)), [wh]);
  const all = (whs.data?.items ?? []).filter((w) => w.active);
  const a = abcQ.data;
  const start = async () => {
    setTried(true);
    if (!wh) return;
    const r = await act.run(() => api.post<{ id: number; number: string }>("/stock-counts", { warehouseId: Number(wh), abcClass: abc || null, notes: notes.trim() || null }));
    if (r) {
      refreshNav();
      onDone(r.id);
    }
  };
  return (
    <Dialog open size="md" onClose={onClose} title={t("sc.new.title")} description={t("sc.new.hint")}
      footer={<><Button variant="ghost" onClick={onClose}>{t("sc.close")}</Button><Button loading={act.busy} onClick={() => void start()}>{t("sc.new.start")}</Button></>}>
      <div class="inv-form">
        {whs.error ? <InlineAlert tone="danger" title={t("sc.loadFail")}>{whs.error.message}</InlineAlert> : null}
        <Field label={t("sc.new.wh")} required error={tried && !wh ? t("sc.new.pickWh") : null}>
          <Select value={wh} options={[{ value: "", label: t("sc.new.pick") }, ...all.map((w) => ({ value: String(w.id), label: w.name }))]} onChange={(e) => { setWh(text(e)); setAbc(""); }} />
        </Field>
        <Field label={t("sc.new.abc")} hint={a ? t("sc.new.counts", { a: formatNumber(a.A), b: formatNumber(a.B), c: formatNumber(a.C) }) : undefined}>
          <Select value={abc} options={[{ value: "", label: t("sc.abc.all") }, ...ABC_ORDER.map((c) => ({ value: c, label: t(`sc.abc.${c}` as CopyKey) }))]} onChange={(e) => setAbc(text(e))} />
        </Field>
        <Field label={t("sc.new.notes")}><Textarea rows={2} maxLength={300} value={notes} onInput={(e) => setNotes(text(e))} /></Field>
      </div>
    </Dialog>
  );
}

function DetailDialog({ id, onClose, onDone }: { id: number; onClose: () => void; onDone: () => void }) {
  const act = useAct();
  const q = useQuery((signal) => api.get<CountDetail>(`/stock-counts/${id}`, { signal }), [id]);
  const d = q.data;
  const [edits, setEdits] = useState<Record<number, Draft>>({});
  const [mode, setMode] = useState<"approve" | "reject" | "cancel" | null>(null);
  const [why, setWhy] = useState("");
  const [tried, setTried] = useState(false);
  const drafts = useMemo(() => {
    const m = new Map<number, Draft>();
    for (const l of d?.lines ?? []) m.set(l.id, edits[l.id] ?? { counted: l.countedQty === null ? "" : String(n3(l.countedQty)), reason: l.diffReason ?? "" });
    return m;
  }, [d, edits]);
  const setE = (lineId: number, patch: Partial<Draft>) => setEdits((e) => ({ ...e, [lineId]: { ...(drafts.get(lineId) ?? { counted: "", reason: "" }), ...patch } }));
  const payload = () => (d?.lines ?? []).map((l) => ({ lineId: l.id, countedQty: drafts.get(l.id)?.counted ?? "", diffReason: drafts.get(l.id)?.reason ?? "" }));
  const done = () => { refreshNav(); onDone(); };
  const save = async () => {
    const r = await act.run(() => api.patch(`/stock-counts/${id}/lines`, { lines: payload() }), t("sc.d.saved"));
    if (r !== undefined) void q.refetch();
  };
  const sp = d && d.canCount ? submitProblem(d.lines, drafts) : null;
  const submit = async () => {
    setTried(true);
    if (!d || sp) return;
    const r = await act.run(() => api.post<{ status: string }>(`/stock-counts/${id}/submit`, { lines: payload() }), t("sc.d.submitted"));
    if (r) done();
  };
  const decide = async () => {
    setTried(true);
    if (!mode) return;
    if (mode === "approve") {
      const r = await act.run(() => api.post(`/stock-counts/${id}/approve`, { note: why.trim() || null }), t("sc.d.approved.ok"));
      if (r !== undefined) done();
      return;
    }
    if (!reasonOk(why)) return;
    const r = mode === "reject"
      ? await act.run(() => api.post(`/stock-counts/${id}/reject`, { reason: why.trim() }), t("sc.d.rejected.ok"))
      : await act.run(() => api.post(`/stock-counts/${id}/cancel`, { reason: why.trim() }), t("sc.d.cancelled.ok"));
    if (r !== undefined) done();
  };
  const tl = d ? tally(d.lines, drafts) : null;
  const est = d && d.canSeeValue ? estimatedValue(d.lines, drafts) : null;
  const editable = !!d?.canCount && !mode;
  const showDiffReason = (diff: number | null, l: { diffReason: string | null }, dr: Draft | undefined) => (diff !== null && diff !== 0) || !!(dr?.reason || l.diffReason);
  return (
    <Dialog open size="lg" onClose={onClose} title={t("sc.d.title", { n: d?.number ?? "" })} description={d ? t("sc.d.sub", { w: d.warehouseName, a: d.abcClass ? t("sc.abc.short", { c: d.abcClass }) : t("sc.abc.all") }) : undefined}
      footer={
        <>
          <Button variant="ghost" onClick={mode ? () => { setMode(null); setWhy(""); setTried(false); } : onClose}>{t(mode ? "sc.d.back" : "sc.close")}</Button>
          {d && !mode && d.canCount ? <Button variant="secondary" loading={act.busy} onClick={() => void save()}>{t("sc.d.save")}</Button> : null}
          {d && !mode && d.canCount ? <Button loading={act.busy} onClick={() => void submit()}>{t("sc.d.submit")}</Button> : null}
          {d && !mode && d.canDecide ? <Button onClick={() => setMode("approve")}>{t("sc.d.approve")}</Button> : null}
          {d && !mode && d.canDecide ? <Button variant="danger" onClick={() => setMode("reject")}>{t("sc.d.reject")}</Button> : null}
          {d && !mode && d.canCancel ? <Button variant="secondary" onClick={() => setMode("cancel")}>{t("sc.d.cancel")}</Button> : null}
          {mode ? <Button variant={mode === "approve" ? "primary" : "danger"} loading={act.busy} onClick={() => void decide()}>{t(mode === "approve" ? "sc.d.confirmApprove" : mode === "reject" ? "sc.d.confirmReject" : "sc.d.confirmCancel")}</Button> : null}
        </>
      }>
      {q.error ? <InlineAlert tone="danger" title={t("sc.loadFail")}>{q.error.message}</InlineAlert> : null}
      {d ? (
        <div class="inv-form">
          <div class="wh-pills">
            <StatusPill tone={COUNT_TONE[d.status]}>{t(`sc.status.${d.status}` as CopyKey)}</StatusPill>
            {d.approvalLevel && d.approvalLevel !== "none" ? <StatusPill tone={d.approvalLevel === "top" ? "danger" : "info"}>{t(`sc.level.${d.approvalLevel}` as CopyKey)}</StatusPill> : null}
          </div>
          {d.decisionNote ? <p class="inv-muted">{t("sc.d.decisionNote", { n: d.decisionNote })}</p> : null}
          {tl ? <p class="wh-meta">{t("sc.d.progress", { c: formatNumber(tl.counted), t: formatNumber(tl.total), d: formatNumber(tl.diffs) })}</p> : null}
          {est !== null ? <p class="wh-meta">{t("sc.d.value", { v: formatNumber(d.status === "open" ? est : n3(d.totalDiffValue)) })}{d.threshold !== null ? ` • ${t("sc.d.threshold", { v: formatNumber(d.threshold) })}` : ""}</p> : <p class="inv-muted">{t("sc.d.noValue")}</p>}
          {d.lines.map((l) => {
            const dr = drafts.get(l.id);
            const diff = diffOf(l, dr);
            return (
              <div class="wt-line" key={l.id}>
                <div><strong>{l.itemName}</strong>{l.abcClass ? <StatusPill tone="neutral">{l.abcClass}</StatusPill> : null}<p class="wh-meta">{t("sc.d.system")}: {formatNumber(n3(l.systemQty))} {l.unit ?? ""}{diff !== null && diff !== 0 ? ` • ${t("sc.d.diff")}: ${diff > 0 ? "+" : ""}${formatNumber(diff)}` : ""}</p></div>
                {editable ? (
                  <>
                    <Field label={t("sc.d.counted")}><Input type="number" inputMode="decimal" min="0" value={dr?.counted ?? ""} onInput={(e) => setE(l.id, { counted: text(e) })} /></Field>
                    {showDiffReason(diff, l, dr) ? <Field label={t("sc.d.reason")} hint={t("sc.d.reasonHint")}><Input value={dr?.reason ?? ""} onInput={(e) => setE(l.id, { reason: text(e) })} /></Field> : null}
                  </>
                ) : (
                  <p class="wh-meta">{t("sc.d.counted")}: {l.countedQty === null ? "—" : formatNumber(n3(l.countedQty))}{l.diffReason ? ` • ${l.diffReason}` : ""}</p>
                )}
              </div>
            );
          })}
          {tried && sp ? <InlineAlert tone="warn" title={t(PROBLEM_KEY[sp] as CopyKey)}>{t(PROBLEM_KEY[sp] as CopyKey)}</InlineAlert> : null}
          {mode ? (
            <Field label={t(mode === "approve" ? "sc.d.note" : "sc.d.why")} hint={mode === "approve" ? undefined : t("sc.d.whyHint")} error={tried && mode !== "approve" && !reasonOk(why) ? t("sc.d.whyHint") : null}>
              <Textarea rows={2} maxLength={300} value={why} onInput={(e) => setWhy(text(e))} />
            </Field>
          ) : null}
        </div>
      ) : null}
    </Dialog>
  );
}

/** صفحة الجرد والتسويات: «مستنية اعتمادي» و«الكل»، جرد جديد (كله أو فئة ABC)، عدّ وتسليم واعتماد/رفض/إلغاء. */
export function StockCounts() {
  const q = useQuery((signal) => api.get<ListDto>("/stock-counts", { signal }), []);
  const [tab, setTab] = useState("awaiting");
  const [open, setOpen] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const items = q.data?.items ?? [];
  const awaiting = items.filter((r) => r.awaitingMe);
  const done = () => { setOpen(null); setAdding(false); void q.refetch(); };
  const columns: Column<CountRow>[] = [
    { key: "no", header: t("sc.col.no"), cell: (r) => r.number ?? r.id, mobile: "title" },
    { key: "wh", header: t("sc.col.wh"), cell: (r) => r.warehouseName },
    { key: "abc", header: t("sc.col.abc"), cell: (r) => (r.abcClass ? t("sc.abc.short", { c: r.abcClass }) : t("sc.abc.all")), mobile: "hide" },
    { key: "lines", header: t("sc.col.lines"), cell: (r) => formatNumber(r.lines), numeric: true, mobile: "hide" },
    ...(q.data?.canSeeValue ? [{ key: "value", header: t("sc.col.value"), cell: (r: CountRow) => (r.totalDiffValue === null ? "—" : formatNumber(n3(r.totalDiffValue))), numeric: true, mobile: "hide" as const }] : []),
    { key: "when", header: t("sc.col.when"), cell: (r) => formatDateTime(r.createdAt), mobile: "hide" },
    { key: "status", header: t("sc.col.status"), cell: (r) => <StatusPill tone={COUNT_TONE[r.status]}>{t(`sc.status.${r.status}` as CopyKey)}</StatusPill> },
    { key: "open", header: "", cell: (r) => <Button size="sm" variant="secondary" onClick={() => setOpen(r.id)}>{t("sc.open")}</Button> },
  ];
  const table = (rows: CountRow[]) => <DataTable columns={columns} rows={rows} rowKey={(r) => r.id} caption={t("sc.title")} loading={q.loading} empty={<EmptyState title={t("sc.empty")} compact />} />;
  return (
    <div class="ad-page">
      <h1 class="ad-title">{t("sc.title")}</h1>
      <p class="st-login__sub">{t("sc.sub")}</p>
      {q.error ? <InlineAlert tone="danger" title={t("sc.loadFail")} action={<Button size="sm" variant="secondary" onClick={() => void q.refetch()}>{t("sc.retry")}</Button>}>{q.error.message}</InlineAlert> : null}
      <div class="wh-bar">{q.data?.canAct ? <Button icon={Plus} onClick={() => setAdding(true)}>{t("sc.new")}</Button> : null}</div>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "awaiting", label: `${t("sc.tab.awaiting")} (${formatNumber(awaiting.length)})`, panel: table(awaiting) }, { id: "all", label: t("sc.tab.all"), panel: table(items) }]} />
      {adding ? <NewDialog onClose={() => setAdding(false)} onDone={(id) => { setAdding(false); void q.refetch(); setOpen(id); }} /> : null}
      {open !== null ? <DetailDialog id={open} onClose={() => setOpen(null)} onDone={done} /> : null}
    </div>
  );
}
