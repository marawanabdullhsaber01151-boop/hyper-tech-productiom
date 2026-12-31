import "../copy/production";
import { useState } from "preact/hooks";
import { useAct } from "../admin/act";
import { api } from "../admin/api";
import { useQuery } from "../api/hooks";
import { t, type CopyKey } from "../copy";
import { Button, DataTable, EmptyState, Field, InlineAlert, Input, type Column } from "../design/components";
import { formatNumber } from "../lib/format";
import { HandoverDialog, type HandoverCard } from "./Handover";

interface PCard { id: number; cardNumber: string; workerName: string; goodQty: string; handedQty: string }
interface Preview { date: string; running: number; cartons?: { count: number; pieces: number }; cards: PCard[]; totals: { cardsCount: number; goodQty: string; scrapQty: string; reworkQty: string; stoppageMinutes: number }; gate: { code: string; message: string } | null }
interface Closure { id: number; closureNumber: string; closureDate: string; shiftCode: string | null; cardsCount: number; goodQty: string; scrapQty: string }
const val = (e: Event) => (e.target as HTMLInputElement).value;
const n = (s: string) => formatNumber(Number(s));
const remOf = (c: PCard) => Math.max(0, Math.round(Number(c.goodQty) * 1000) - Math.round(Number(c.handedQty) * 1000)) / 1000;

/** إقفال وردية الإنتاج (ADR 0089): معاينة الكروت المنتهية + بوابة التسليم، ثم الإقفال. */
export function ShiftClosure() {
  const [date, setDate] = useState("");
  const [shift, setShift] = useState("");
  const [notes, setNotes] = useState("");
  const [dlg, setDlg] = useState<HandoverCard | null>(null);
  const act = useAct();
  const q = useQuery((signal) => api.get<Preview>(`/shift-closures/preview?${new URLSearchParams({ ...(date ? { date } : {}), ...(shift.trim() ? { shift: shift.trim() } : {}) })}`, { signal }), [date, shift]);
  const hist = useQuery((signal) => api.get<Closure[]>("/shift-closures", { signal }), []);
  const p = q.data && "cards" in q.data ? q.data : null;
  const refresh = async () => { await Promise.all([q.refetch(), hist.refetch()]); };
  const close = async () => {
    const ok = await act.run(async () => { await api.post<unknown>("/shift-closures", { closureDate: p?.date ?? date, ...(shift.trim() ? { shiftCode: shift.trim() } : {}), ...(notes.trim() ? { notes: notes.trim() } : {}) }); return true; }, t("prd.sc.closed"));
    if (ok) { setNotes(""); await refresh(); }
  };
  const columns: Column<PCard>[] = [
    { key: "no", header: t("prd.sc.col.card"), cell: (c) => <strong>{c.cardNumber}</strong>, mobile: "title" },
    { key: "w", header: t("prd.sc.col.worker"), cell: (c) => c.workerName },
    { key: "g", header: t("prd.sc.col.good"), cell: (c) => n(c.goodQty), numeric: true },
    { key: "h", header: t("prd.sc.col.handed"), cell: (c) => n(c.handedQty), numeric: true },
    { key: "r", header: t("prd.sc.col.rem"), cell: (c) => formatNumber(remOf(c)), numeric: true },
    { key: "a", header: t("prd.req.col.action"), cell: (c) => (remOf(c) > 0 ? <Button size="sm" onClick={() => setDlg({ id: c.id, cardNumber: c.cardNumber, goodQty: c.goodQty, handedQty: c.handedQty })}>{t("prd.jc.handover")}</Button> : null) },
  ];
  const hcols: Column<Closure>[] = [
    { key: "no", header: t("prd.sc.hcol.no"), cell: (c) => <strong>{c.closureNumber}</strong>, mobile: "title" },
    { key: "d", header: t("prd.sc.hcol.date"), cell: (c) => c.closureDate },
    { key: "s", header: t("prd.sc.hcol.shift"), cell: (c) => c.shiftCode ?? t("prd.sc.noShift") },
    { key: "c", header: t("prd.sc.hcol.cards"), cell: (c) => String(c.cardsCount), numeric: true },
    { key: "g", header: t("prd.sc.hcol.good"), cell: (c) => n(c.goodQty), numeric: true },
    { key: "x", header: t("prd.sc.hcol.scrap"), cell: (c) => n(c.scrapQty), numeric: true },
  ];
  return (
    <>
      <p class="prd-muted">{t("prd.sc.sub")}</p>
      <div class="prd-toolbar">
        <Field label={t("prd.sc.date")}><Input type="date" value={date || p?.date || ""} onInput={(e) => setDate(val(e))} /></Field>
        <Field label={t("prd.sc.shift")}><Input value={shift} onInput={(e) => setShift(val(e))} /></Field>
      </div>
      {q.error ? <InlineAlert tone="danger" title={t("prd.err")}>{q.error.message}</InlineAlert> : null}
      {p?.gate ? <InlineAlert tone="warn">{t(`prd.sc.gate.${p.gate.code}` as CopyKey)}</InlineAlert> : null}
      {p ? <p class="prd-muted">{t("prd.sc.totals", { n: String(p.totals.cardsCount), good: n(p.totals.goodQty), scrap: n(p.totals.scrapQty), rework: n(p.totals.reworkQty), stop: formatNumber(p.totals.stoppageMinutes) })}</p> : null}
      {p?.cartons ? <p class="prd-muted">{t("prd.sc.cartons", { n: formatNumber(p.cartons.count), p: formatNumber(p.cartons.pieces) })}</p> : null}
      <DataTable columns={columns} rows={p?.cards ?? []} rowKey={(c) => c.id} caption={t("prd.sc.caption")} loading={q.loading} empty={<EmptyState title={t("prd.sc.empty")} compact />} />
      <Field label={t("prd.sc.notes")}><Input value={notes} onInput={(e) => setNotes(val(e))} /></Field>
      <div class="prd-toolbar"><Button loading={act.busy} disabled={!p || p.gate !== null} onClick={() => void close()}>{t("prd.sc.close")}</Button></div>
      <h2 class="prd-my-sec__title">{t("prd.sc.history")}</h2>
      <DataTable columns={hcols} rows={Array.isArray(hist.data) ? hist.data : []} rowKey={(c) => c.id} caption={t("prd.sc.history")} loading={hist.loading} empty={<EmptyState title={t("prd.sc.hempty")} compact />} />
      {dlg ? <HandoverDialog card={dlg} canVoid onClose={() => setDlg(null)} onDone={async () => { setDlg(null); await refresh(); }} /> : null}
    </>
  );
}
