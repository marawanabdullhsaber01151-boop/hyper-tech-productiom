import "../copy/production";
import { useState } from "preact/hooks";
import { api } from "../admin/api";
import { useQuery } from "../api/hooks";
import { t } from "../copy";
import { Button, DataTable, EmptyState, InlineAlert, Input, Stat, StatusPill, type Column } from "../design/components";
import { RefreshCw } from "../design/icons";
import { formatNumber } from "../lib/format";
import { filterWipItems, wipStats, type WipItem, type WipItemsData } from "./wipItemsCore";

const val = (e: Event) => (e.target as HTMLInputElement).value;

/** بيانات المنتجات الوسيطة: الرصيد في مخزن تحت التشغيل، وصفاتها، وعدد الوصفات التامة اللي بتستهلكها. قراءة بس. */
export function ProductionWipItems() {
  const q = useQuery((signal) => api.get<WipItemsData>("/wip-items", { signal }), []);
  const [search, setSearch] = useState("");
  const all = q.data?.items ?? [];
  const rows = filterWipItems(all, search);
  const s = wipStats(all);

  const columns: Column<WipItem>[] = [
    { key: "code", header: t("prd.wi.col.code"), cell: (r) => r.code },
    { key: "name", header: t("prd.wi.col.name"), cell: (r) => r.name },
    { key: "qty", header: t("prd.wi.col.qty"), cell: (r) => (r.inventoryItemId === null ? <span class="prd-muted">{t("prd.wi.noStock")}</span> : `${formatNumber(Number(r.qty))} ${r.baseUnit}`) },
    { key: "min", header: t("prd.wi.col.min"), cell: (r) => (Number(r.minStock) > 0 ? `${formatNumber(Number(r.minStock))} ${r.baseUnit}` : "—") },
    { key: "recipes", header: t("prd.wi.col.recipes"), cell: (r) => formatNumber(r.recipes) },
    { key: "usedIn", header: t("prd.wi.col.usedIn"), cell: (r) => formatNumber(r.usedIn) },
    { key: "flags", header: t("prd.wi.col.flags"), cell: (r) => (
      <div class="prd-toolbar">
        {!r.active ? <StatusPill tone="neutral">{t("prd.wi.flag.inactive")}</StatusPill> : null}
        {r.noRecipe ? <StatusPill tone="warn">{t("prd.wi.flag.noRecipe")}</StatusPill> : null}
        {r.belowMin ? <StatusPill tone="danger">{t("prd.wi.flag.belowMin")}</StatusPill> : null}
        {r.unused ? <StatusPill tone="neutral">{t("prd.wi.flag.unused")}</StatusPill> : null}
      </div>
    ) },
  ];

  return (
    <>
      <div class="prd-stats">
        <Stat label={t("prd.wi.stat.total")} value={formatNumber(s.total)} />
        <Stat label={t("prd.wi.stat.noRecipe")} value={formatNumber(s.noRecipe)} tone="warn" />
        <Stat label={t("prd.wi.stat.belowMin")} value={formatNumber(s.belowMin)} tone="danger" />
        <Stat label={t("prd.wi.stat.unused")} value={formatNumber(s.unused)} />
      </div>
      {q.data?.nextCode ? <p class="prd-muted">{t("prd.wi.next", { code: q.data.nextCode })}</p> : null}
      <div class="prd-toolbar">
        <Input aria-label={t("prd.wi.search")} placeholder={t("prd.wi.search")} value={search} onInput={(e) => setSearch(val(e))} />
        <Button variant="ghost" icon={RefreshCw} onClick={() => void q.refetch()}>{t("prd.wi.refresh")}</Button>
      </div>
      {q.error ? <InlineAlert tone="danger" title={t("prd.err")} action={<Button size="sm" variant="secondary" onClick={() => void q.refetch()}>{t("common.retry")}</Button>}>{q.error.message}</InlineAlert> : null}
      <DataTable columns={columns} rows={rows} rowKey={(r) => r.id} caption={t("prd.wi.caption")} loading={q.loading} empty={<EmptyState title={t("prd.wi.empty")} compact />} />
    </>
  );
}
