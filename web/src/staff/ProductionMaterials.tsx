import "../copy/production";
import { useState } from "preact/hooks";
import { useAct } from "../admin/act";
import { api } from "../admin/api";
import { useQuery } from "../api/hooks";
import { t, type CopyKey } from "../copy";
import { Button, Dialog, Field, InlineAlert, Radio, Select, StatusPill, Textarea } from "../design/components";
import { formatNumber } from "../lib/format";
import { PREPARE_ONLY_ROLES, chosenSource, decisionBody, defaultMode, defaultQty, materialsError, shortMaterials, sourceError, sourcesOf, shortageOf, wipCovered, wipShortage, type CheckedMaterial, type MaterialsMode } from "./materialsRules";
import { InternalOrderDialog, type InternalOrderInitial } from "./ProductionInternalOrder";
import { canCreateInternalOrder } from "./orderRules";
import type { OrderRow } from "./ProductionOrders";

const val = (e: Event) => (e.target as HTMLInputElement).value;
const MODES: readonly MaterialsMode[] = ["approve", "partial", "reject"];

/** قرار المخزن على خامات أمر الإنتاج: فحص حي للمتاح، ثم اعتماد كامل أو جزئي أو رفض بسبب. */
export function MaterialsDialog({ row, role, onClose, onDone }: { row: OrderRow; role: string; onClose: () => void; onDone: () => void | Promise<void> }) {
  const act = useAct();
  const check = useQuery((signal) => api.get<{ materials: CheckedMaterial[]; allSufficient: boolean }>(`/production-workflow/${row.id}/materials-check`, { signal }), [row.id]);
  const list = check.data?.materials ?? [];
  const [picked, setPicked] = useState<MaterialsMode | null>(null);
  const [typed, setTyped] = useState<Record<number, string>>({});
  const [comment, setComment] = useState("");
  const [chosen, setChosen] = useState<Record<number, number | undefined>>({});
  const [ordering, setOrdering] = useState<InternalOrderInitial | null>(null);
  const mode = picked ?? defaultMode(list);
  const qtys: Record<number, string> = {};
  for (const m of list) qtys[m.inventoryItemId] = typed[m.inventoryItemId] ?? defaultQty(m);
  const short = shortMaterials(list);
  const base = materialsError({ mode, comment, list, qtys });
  const prepareOnly = (PREPARE_ONLY_ROLES as readonly string[]).includes(role);
  const src = base.code === null ? sourceError({ mode, list, qtys, chosen, prepareOnly }) : { code: null, names: [] as string[] };
  const problem = base.code === null && src.code !== null ? src : base;
  const showWarehouses = mode !== "reject" && list.some((m) => m.warehouses);
  const ready = check.data !== null && check.data !== undefined && !check.loading;

  const wipHint = (m: CheckedMaterial) => {
    const open = m.wip?.openOrders ?? [];
    const list = open.map((o) => t("prd.ord.m.wipOne", { no: o.orderNumber, qty: `${formatNumber(Number(o.qty))} ${m.unit}` })).join(t("prd.ord.m.sep"));
    const w = wipShortage(m);
    const info = open.length
      ? <p class="prd-muted">{wipCovered(m) ? t("prd.ord.m.wipOpen", { list }) : t("prd.ord.m.wipOpenMore", { list, n: formatNumber(Number(w?.qty ?? 0)), unit: m.unit })}</p>
      : null;
    if (!w) return info;
    if (w.recipeId === null) return <p class="prd-muted">{t("prd.ord.m.wipNoRecipe")}</p>;
    if (!canCreateInternalOrder(role)) return <>{info}<p class="prd-muted">{t("prd.ord.m.wipAsk")}</p></>;
    return <>{info}<Button size="sm" variant="secondary" onClick={() => setOrdering({ recipeId: w.recipeId!, qty: w.qty, unit: m.unit, forOrderId: row.id, notes: t("prd.ord.m.wipNote", { no: row.orderNumber }) })}>{t("prd.ord.m.wipAction")}</Button></>;
  };

  const send = async () => {
    const ok = await act.run(async () => {
      await api.patch<unknown>(`/production-workflow/${row.id}/warehouse-action`, decisionBody({ mode, comment, list, qtys, sources: sourcesOf(mode, list, qtys, chosen) }));
      return true;
    }, t("prd.ord.m.done"));
    if (ok) await onDone();
  };
  // W7-3: اقتراح «اطلب إنتاج وسيط». الحوار الداخلي بيحل محل حوار الخامات وبيرجع له (الحالة محفوظة).
  if (ordering) return <InternalOrderDialog initial={ordering} onClose={() => setOrdering(null)} onDone={() => setOrdering(null)} />;
  const problemText = problem.code === null ? undefined : t(`prd.ord.m.err.${problem.code}` as CopyKey, { names: problem.names.join(t("prd.ord.m.sep")) });

  return (
    <Dialog
      open
      onClose={onClose}
      title={t("prd.ord.m.title", { no: row.orderNumber })}
      footer={<><Button variant="ghost" onClick={onClose}>{t("common.cancel")}</Button><Button variant={mode === "reject" ? "danger" : "primary"} loading={act.busy} disabled={!ready || problem.code !== null} onClick={() => void send()}>{t("prd.ord.m.send")}</Button></>}
    >
      <div class="prd-form">
        <p class="prd-muted">{t("prd.ord.m.text")}</p>
        <p><strong>{row.productName}</strong> | {formatNumber(Number(row.qty))} {row.unit}</p>
        {check.error ? <InlineAlert tone="danger" title={t("prd.ord.m.fail")}>{check.error.message}</InlineAlert> : null}
        {check.loading ? <p class="prd-muted">{t("prd.ord.m.loading")}</p> : null}
        {ready && !list.length ? <InlineAlert tone="info">{t("prd.ord.m.empty")}</InlineAlert> : null}
        {ready && list.length ? (
          <>
            <p class={short.length ? "prd-warn" : "prd-ok"}>{short.length ? t("prd.ord.m.summary", { short: formatNumber(short.length), total: formatNumber(list.length) }) : t("prd.ord.m.allOk")}</p>
            <div class="prd-scroll">
              <table class="prd-mat">
                <caption class="prd-sr">{t("prd.ord.m.caption")}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t("prd.ord.m.col.material")}</th>
                    <th scope="col">{t("prd.ord.m.col.required")}</th>
                    <th scope="col">{t("prd.ord.m.col.available")}</th>
                    <th scope="col">{t("prd.ord.m.col.state")}</th>
                    {showWarehouses ? <th scope="col">{t("prd.ord.m.col.warehouse")}</th> : null}
                    {mode === "partial" ? <th scope="col">{t("prd.ord.m.col.approved")}</th> : null}
                  </tr>
                </thead>
                <tbody>
                  {list.map((m) => (
                    <tr key={m.inventoryItemId}>
                      <th scope="row">{m.materialName}</th>
                      <td>
                        {m.unitUnresolved ? <StatusPill tone="danger">{t("prd.ord.m.unitUnresolved", { qty: formatNumber(Number(m.lineQty ?? 0)), unit: m.lineUnit ?? "" })}</StatusPill> : (
                          <>
                            {formatNumber(Number(m.requestedQty))} {m.unit}
                            {m.lineUnit && m.lineUnit !== m.unit ? <small class="eng-muted"> {t("prd.ord.m.fromLine", { qty: formatNumber(Number(m.lineQty ?? 0)), unit: m.lineUnit })}</small> : null}
                          </>
                        )}
                      </td>
                      <td>{formatNumber(Number(m.availableQty))} {m.unit}</td>
                      <td>{m.sufficient ? <StatusPill tone="success">{t("prd.ord.m.ok")}</StatusPill> : <><StatusPill tone="danger">{t("prd.ord.m.short", { n: formatNumber(shortageOf(m)), unit: m.unit })}</StatusPill>{wipHint(m)}</>}</td>
                      {showWarehouses ? (
                        <td>
                          {m.warehouses?.length ? (
                            <Select
                              aria-label={t("prd.ord.m.whFor", { name: m.materialName })}
                              value={String(chosenSource(m, chosen) ?? "")}
                              options={[{ value: "", label: t("prd.ord.m.whAuto") }, ...m.warehouses.map((w) => ({ value: String(w.warehouseId), label: t("prd.ord.m.whOpt", { name: w.name, qty: formatNumber(Number(w.qty)) }) }))]}
                              onChange={(e) => setChosen({ ...chosen, [m.inventoryItemId]: val(e) ? Number(val(e)) : undefined })}
                            />
                          ) : (
                            <span class="prd-muted">{t("prd.ord.m.whNone")}</span>
                          )}
                        </td>
                      ) : null}
                      {mode === "partial" ? (
                        <td>
                          <input
                            class="prd-qty"
                            inputMode="decimal"
                            aria-label={t("prd.ord.m.qtyFor", { name: m.materialName })}
                            value={qtys[m.inventoryItemId]}
                            onInput={(e) => setTyped({ ...typed, [m.inventoryItemId]: val(e) })}
                          />
                        </td>
                      ) : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : null}
        {ready ? (
          <>
            <div role="radiogroup" aria-label={t("prd.ord.m.mode")} class="prd-modes">
              {MODES.map((m) => (
                <Radio key={m} name={`mode-${row.id}`} label={t(`prd.ord.m.mode.${m}` as CopyKey)} checked={mode === m} disabled={m === "approve" && short.length > 0} onChange={() => setPicked(m)} />
              ))}
            </div>
            {mode === "approve" ? <p class="prd-muted">{prepareOnly ? t("prd.ord.m.after.prepare") : t("prd.ord.m.after.deduct")}</p> : null}
            {mode === "partial" ? <p class="prd-muted">{prepareOnly ? t("prd.ord.m.after.prepare") : t("prd.ord.m.after.deduct")}</p> : null}
            {mode === "reject" ? <p class="prd-muted">{t("prd.ord.m.after.reject")}</p> : null}
            <Field label={mode === "reject" ? t("prd.ord.m.reason") : t("prd.ord.m.note")} required={mode === "reject"} error={mode === "reject" && comment && problem.code === "reason" ? t("prd.ord.m.err.reason") : undefined}>
              <Textarea rows={2} maxLength={300} value={comment} onInput={(e) => setComment(val(e))} />
            </Field>
            {problemText && !(mode === "reject" && problem.code === "reason") ? <InlineAlert tone="warn">{problemText}</InlineAlert> : null}
          </>
        ) : null}
      </div>
    </Dialog>
  );
}
