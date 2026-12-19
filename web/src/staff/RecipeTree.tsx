import "../copy/engineering";
import { useEffect, useState } from "preact/hooks";
import { useAct } from "../admin/act";
import { api } from "../admin/api";
import { t } from "../copy";
import { Button, DataTable, EmptyState, Field, InlineAlert, Input, Stat, StatusPill, type Column } from "../design/components";
import { formatMoney, formatNumber } from "../lib/format";
import { countKinds, explainParts, explosionError, explosionPath, hasBlocking, ISSUE_COPY, type ExplosionDto, type RawTotalDto, type TreeNodeDto } from "./bomTreeCore";
import { joinNames, piastersToEgp } from "./recipesCore";

const val = (e: Event) => (e.target as HTMLInputElement).value;
const egp = (p: number) => formatMoney(Number(piastersToEgp(p)));

function Why({ n }: { n: TreeNodeDto }) {
  if (!n.explain) return null;
  const parts = explainParts(n.explain);
  return (
    <details class="bom-why">
      <summary>{t("bom.why.title")}</summary>
      <p class="eng-muted">{parts.map((p, i) => <span key={p.key}>{i ? " " : ""}{t(p.key, Object.fromEntries(Object.entries(p.params).map(([k, v]) => [k, typeof v === "number" ? formatNumber(v) : v])))}</span>)}</p>
    </details>
  );
}

function Node({ n, costVisible }: { n: TreeNodeDto; costVisible: boolean }) {
  const label = (
    <span class="bom-node">
      <span class="bom-node__name">{n.name}</span>{" "}
      <span class="bom-node__qty" dir="ltr">{formatNumber(n.qty)} {n.unit}</span>
      {n.scrapPct > 0 ? <span class="eng-muted"> ({t("bom.tree.scrap", { p: formatNumber(n.scrapPct) })}{"\u060C "}{t("bom.tree.net", { n: formatNumber(n.netQty) })})</span> : null}{" "}
      {n.kind === "wip" ? <StatusPill tone="info">{t("bom.tree.wip")}</StatusPill> : null}
      {n.kind === "wip_no_recipe" ? <StatusPill tone="warn">{t("bom.tree.noRecipe")}</StatusPill> : null}
      {costVisible ? <span class="bom-node__cost"> {egp(n.costPiasters)}</span> : null}
      <Why n={n} />
    </span>
  );
  if (!n.children.length) return <li class="bom-leaf">{label}</li>;
  return (
    <li>
      <details open={n.depth <= 2}>
        <summary>{label}</summary>
        <ul class="bom-tree">{n.children.map((c, i) => <Node key={`${c.lineId}-${i}`} n={c} costVisible={costVisible} />)}</ul>
      </details>
    </li>
  );
}

/** شجرة المواد لوصفة: الكمية والطول بيتحددوا هنا، والنتيجة بتنزل لحد الخامة الخام وبالتكلفة لأدوار الأسعار. */
export function RecipeTree({ recipeId }: { recipeId: number }) {
  const act = useAct();
  const [qty, setQty] = useState("");
  const [length, setLength] = useState("");
  const [data, setData] = useState<ExplosionDto | null>(null);
  const [parents, setParents] = useState<Array<{ id: number; name: string }> | null>(null);
  const bad = explosionError(qty, length);
  const run = async () => {
    const d = await act.run(() => api.get<ExplosionDto>(explosionPath(recipeId, qty, length)));
    if (d && d.root && Array.isArray(d.root.children)) setData(d);
  };
  useEffect(() => {
    void api.get<{ parents: Array<{ id: number; name: string }> }>(`/bom/${recipeId}/where-used`).then((r) => setParents(Array.isArray(r?.parents) ? r.parents : null)).catch(() => setParents(null));
  }, [recipeId]);
  useEffect(() => { void run(); }, [recipeId]); // eslint-disable-line react-hooks/exhaustive-deps

  const rawCols: Column<RawTotalDto>[] = [
    { key: "name", header: t("bom.tree.col.name"), cell: (r) => r.name, mobile: "title" },
    { key: "qty", header: t("bom.tree.col.qty"), cell: (r) => `${formatNumber(r.qty)} ${r.unit}` },
    ...(data?.costVisible ? [{ key: "cost", header: t("bom.tree.col.cost"), cell: (r: RawTotalDto) => egp(r.costPiasters) } satisfies Column<RawTotalDto>] : []),
  ];
  const kinds = data ? countKinds(data.root) : null;

  return (
    <div class="eng-stack">
      <div class="eng-toolbar"><h3 class="eng-h">{t("bom.tree.title")}</h3></div>
      <p class="eng-muted">{t("bom.tree.hint")}</p>
      {parents ? <p class="eng-muted">{parents.length ? `${t("bom.whereUsed")} ${joinNames(parents.map((x) => x.name))}` : t("bom.whereUsedNone")}</p> : null}
      <div class="eng-toolbar">
        <Field label={t("bom.tree.qty")} error={bad === "qty" ? t("bom.tree.err.qty") : undefined}><Input inputMode="decimal" value={qty} onInput={(e) => setQty(val(e))} /></Field>
        <Field label={t("bom.tree.length")} hint={t("bom.tree.lengthHint")} error={bad === "length" ? t("bom.tree.err.length") : undefined}><Input inputMode="decimal" value={length} onInput={(e) => setLength(val(e))} /></Field>
        <Button size="sm" loading={act.busy} disabled={bad !== null} onClick={() => void run()}>{t("bom.tree.calc")}</Button>
      </div>
      {data ? (
        <>
          {data.issues.map((i) => (
            <InlineAlert key={`${i.code}-${i.recipeId}-${i.lineId}`} tone={hasBlocking([i]) ? "danger" : "warn"}>{t(ISSUE_COPY[i.code], { name: i.name })}</InlineAlert>
          ))}
          <div class="eng-stats">
            {data.costVisible ? <Stat label={t("bom.tree.total")} value={egp(data.totalCostPiasters)} /> : null}
            {data.costVisible ? <Stat label={t("bom.tree.unit")} value={egp(data.root.unitCostPiasters)} /> : null}
            <Stat label={t("bom.tree.rawCount")} value={formatNumber(kinds?.raw ?? 0)} hint={t("bom.tree.nodes", { n: data.nodeCount })} />
            <Stat label={t("bom.tree.wipCount")} value={formatNumber(kinds?.wip ?? 0)} />
          </div>
          {!data.costVisible ? <p class="eng-muted">{t("bom.tree.costHidden")}</p> : null}
          {data.root.children.length ? <ul class="bom-tree bom-tree--root">{data.root.children.map((c, i) => <Node key={`${c.lineId}-${i}`} n={c} costVisible={data.costVisible} />)}</ul> : <EmptyState title={t("bom.tree.empty")} compact />}
          <h4 class="eng-h">{t("bom.tree.rawTotals")}</h4>
          <DataTable columns={rawCols} rows={data.rawTotals} rowKey={(r) => `${r.inventoryItemId ?? r.name}|${r.unit}`} caption={t("bom.tree.rawTotals")} empty={<EmptyState title={t("bom.tree.empty")} compact />} />
          <p class="eng-muted">{t("bom.tree.lengthNote")}</p>
        </>
      ) : null}
    </div>
  );
}
