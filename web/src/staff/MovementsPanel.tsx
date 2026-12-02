import "../copy/inv";
import "../copy/movements";
import { useCallback, useEffect, useMemo, useState } from "preact/hooks";
import { api } from "../admin/api";
import { useAct } from "../admin/act";
import { t, type CopyKey } from "../copy";
import { Button, DataTable, Dialog, EmptyState, Field, FilterBar, InlineAlert, Input, Select, Stat, StatusPill, Textarea, useToast, type Column } from "../design/components";
import { Download } from "../design/icons";
import { formatDateTime, formatNumber } from "../lib/format";
import { buildCsv } from "./salesCore";
import { buildQuery, filterRows, mergePages, reasonOk, showReverse, totalsOf, type MvPage, type MvRow } from "./movementsCore";

const fmt = (n: number | string | null) => (n === null ? "—" : formatNumber(Number(n) || 0));
const KNOWN = ["purchase", "sale", "production", "adjustment"];
const refLabel = (r: string | null) => {
  if (!r) return "";
  if (KNOWN.includes(r)) return t(`inv.mv.ref.${r}` as CopyKey);
  const k = `mvx.ref.${r}` as CopyKey;
  const v = t(k);
  return v === k ? r : v;
};

interface Props {
  /** مخزن واحد (من تبويب المخزن أو من الاختيار). فاضي مع showWarehouse = تجميع كل المخازن. */
  warehouseId?: number;
  /** بيعرض عمود المخزن وفلتر النوع (شاشة التجميع). */
  aggregate?: boolean;
  canReverse: boolean;
  kind?: string;
  /** المخازن لفلتر شاشة التجميع. */
  warehouses?: Array<{ id: number; name: string }>;
}

/** حركات المخزون بالرصيد قبل وبعد، بترقيم (الأحدث أولًا)، وعكس الحركة اليدوية بسبب بدل حذفها. */
export function MovementsPanel({ warehouseId, aggregate = false, canReverse, kind, warehouses = [] }: Props) {
  const toast = useToast();
  const act = useAct();
  const [wh, setWh] = useState<string>(warehouseId ? String(warehouseId) : "");
  const [type, setType] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [search, setSearch] = useState("");
  const [rows, setRows] = useState<MvRow[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rev, setRev] = useState<MvRow | null>(null);
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);

  const whId = aggregate ? (wh ? Number(wh) : undefined) : warehouseId;
  const path = !aggregate && warehouseId ? `/warehouses/${warehouseId}/movements` : "/stock-movements";

  const load = useCallback(
    async (before: number | null, signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const q = buildQuery({ warehouseId: aggregate ? whId : undefined, kind: aggregate && !whId ? kind : undefined, type, from, to, before });
        const page = await api.get<MvPage>(path, { signal, query: q });
        setRows((prev) => (before ? mergePages(prev, page.items) : page.items));
        setNext(page.next);
      } catch (e) {
        if ((e as { name?: string }).name !== "AbortError") setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    },
    [path, aggregate, whId, kind, type, from, to],
  );
  useEffect(() => {
    const ctl = new AbortController();
    void load(null, ctl.signal);
    return () => ctl.abort();
  }, [load]);

  const shown = useMemo(() => filterRows(rows, search), [rows, search]);
  const totals = useMemo(() => totalsOf(shown), [shown]);

  const doReverse = async () => {
    setTried(true);
    if (!rev || !reasonOk(reason)) return;
    const ok = await act.run(async () => {
      await api.post(`/stock-movements/${rev.id}/reverse`, { reason: reason.trim() });
      return true;
    }, t("mvx.rev.done"));
    if (!ok) return;
    setRev(null);
    setReason("");
    setTried(false);
    void load(null);
  };

  const columns: Column<MvRow>[] = [
    { key: "date", header: t("inv.mv.col.date"), cell: (r) => formatDateTime(r.createdAt), mobile: "hide" },
    { key: "item", header: t("inv.mv.col.item"), cell: (r) => r.itemName, mobile: "title" },
    ...(aggregate ? [{ key: "wh", header: t("mvx.col.wh"), cell: (r: MvRow) => r.warehouseName ?? t("mvx.legacy") } as Column<MvRow>] : []),
    { key: "type", header: t("inv.mv.col.type"), cell: (r) => <StatusPill tone={r.movementType === "in" ? "success" : "warn"}>{t(r.movementType === "in" ? "inv.mv.type.in" : "inv.mv.type.out")}</StatusPill> },
    { key: "qty", header: t("inv.mv.col.qty"), cell: (r) => fmt(r.qty), numeric: true },
    { key: "before", header: t("inv.mv.col.before"), cell: (r) => fmt(r.balanceBefore), numeric: true, mobile: "hide" },
    { key: "after", header: t("inv.mv.col.after"), cell: (r) => fmt(r.balanceAfter), numeric: true },
    { key: "ref", header: t("inv.mv.col.ref"), cell: (r) => refLabel(r.referenceType), mobile: "hide" },
    { key: "notes", header: t("inv.mv.col.notes"), cell: (r) => r.notes ?? "", mobile: "hide" },
    {
      key: "act",
      header: t("mvx.col.act"),
      cell: (r) =>
        r.reversedBy ? <StatusPill tone="neutral">{t("mvx.reversed")}</StatusPill> : showReverse(r, canReverse) ? <Button size="sm" variant="secondary" onClick={() => { setRev(r); setReason(""); setTried(false); }}>{t("mvx.reverse")}</Button> : null,
    },
  ];

  const exportCsv = () => {
    if (!shown.length) {
      toast({ tone: "info", message: t("inv.mv.export.empty") });
      return;
    }
    const csv = buildCsv(
      [t("inv.mv.col.date"), t("inv.mv.col.item"), t("mvx.col.wh"), t("inv.mv.col.type"), t("inv.mv.col.qty"), t("inv.mv.col.before"), t("inv.mv.col.after"), t("inv.mv.col.ref"), t("inv.mv.col.notes")],
      shown.map((r) => [r.createdAt.slice(0, 19).replace("T", " "), r.itemName, r.warehouseName ?? "", t(r.movementType === "in" ? "inv.mv.type.in" : "inv.mv.type.out"), r.qty, String(r.balanceBefore ?? ""), String(r.balanceAfter ?? ""), refLabel(r.referenceType), r.notes ?? ""]),
    );
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    a.download = `stock-movements-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast({ tone: "success", message: t("inv.mv.export.done") });
  };

  const active = (aggregate && wh ? 1 : 0) + (type ? 1 : 0) + (from ? 1 : 0) + (to ? 1 : 0);
  return (
    <div class="inv-moves">
      <div class="inv-stats">
        <Stat label={t("inv.mv.stat.count")} value={fmt(totals.count)} />
        <Stat label={t("inv.mv.stat.in")} value={fmt(totals.inQty)} tone="success" />
        <Stat label={t("inv.mv.stat.out")} value={fmt(totals.outQty)} tone={totals.outQty ? "warn" : "neutral"} />
      </div>
      <FilterBar
        search={search}
        onSearch={setSearch}
        searchLabel={t("inv.mv.search")}
        activeCount={active}
        onClear={() => {
          setWh(warehouseId ? String(warehouseId) : "");
          setType("");
          setFrom("");
          setTo("");
        }}
      >
        {aggregate ? <Select aria-label={t("mvx.f.wh")} value={wh} options={[{ value: "", label: t("mvx.f.wh.all") }, ...warehouses.map((w) => ({ value: String(w.id), label: w.name }))]} onChange={(e) => setWh((e.target as HTMLSelectElement).value)} /> : null}
        <Select aria-label={t("inv.mv.f.type")} value={type} options={[{ value: "", label: t("inv.mv.type.all") }, { value: "in", label: t("inv.mv.type.in") }, { value: "out", label: t("inv.mv.type.out") }]} onChange={(e) => setType((e.target as HTMLSelectElement).value)} />
        <Input type="date" aria-label={t("inv.mv.f.date")} value={from} onInput={(e) => setFrom((e.target as HTMLInputElement).value)} />
        <Input type="date" aria-label={t("inv.mv.f.date")} value={to} onInput={(e) => setTo((e.target as HTMLInputElement).value)} />
      </FilterBar>
      <div class="inv-bar">
        <Button variant="secondary" icon={Download} onClick={exportCsv}>{t("inv.mv.export")}</Button>
      </div>
      {error ? <InlineAlert tone="danger" title={t("mvx.loadFail")} action={<Button size="sm" variant="secondary" onClick={() => void load(null)}>{t("mvx.retry")}</Button>}>{error}</InlineAlert> : null}
      <DataTable columns={columns} rows={shown} rowKey={(r) => r.id} caption={t("inv.mv.caption")} loading={loading && rows.length === 0} empty={<EmptyState title={t("inv.mv.empty.title")} description={t("inv.mv.empty.body")} compact />} />
      {next ? (
        <div class="inv-bar">
          <Button variant="secondary" loading={loading} onClick={() => void load(next)}>{t("mvx.more")}</Button>
        </div>
      ) : rows.length > 0 ? (
        <p class="inv-muted">{t("mvx.end")}</p>
      ) : null}
      {rev ? (
        <Dialog
          open
          size="sm"
          onClose={() => setRev(null)}
          title={t("mvx.rev.title")}
          description={t("mvx.rev.desc")}
          footer={
            <>
              <Button variant="ghost" onClick={() => setRev(null)}>{t("mvx.rev.cancel")}</Button>
              <Button variant="danger" loading={act.busy} onClick={() => void doReverse()}>{t("mvx.rev.confirm")}</Button>
            </>
          }
        >
          <p class="inv-muted">{rev.itemName} — {t(rev.movementType === "in" ? "inv.mv.type.in" : "inv.mv.type.out")} {fmt(rev.qty)}</p>
          <Field label={t("mvx.rev.reason")} required error={tried && !reasonOk(reason) ? t("mvx.rev.need") : null}>
            <Textarea rows={3} value={reason} maxLength={300} onInput={(e) => setReason((e.currentTarget as HTMLTextAreaElement).value)} />
          </Field>
        </Dialog>
      ) : null}
    </div>
  );
}
