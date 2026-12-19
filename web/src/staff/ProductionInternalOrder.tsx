import "../copy/production";
import { useState } from "preact/hooks";
import { useAct } from "../admin/act";
import { api } from "../admin/api";
import { useQuery } from "../api/hooks";
import { t, type CopyKey } from "../copy";
import { Button, Dialog, Field, InlineAlert, Input, Select, Textarea } from "../design/components";
import { ORDER_PRIORITIES, cairoToday, internalOrderError } from "./orderRules";
import { normalizeNumber } from "./recipesCore";

interface Recipe { id: number; productName: string; productCode: string | null }
const val = (e: Event) => (e.target as HTMLInputElement).value;

export interface InternalOrderInitial { recipeId: number; qty: string; unit: string; notes?: string; /** ADR 0072: الأمر اللي الوسيط معمول عشانه (رابط حقيقي، مش ملاحظة). */ forOrderId?: number }

/** أمر إنتاج داخلي لمنتج وسيط (تحت التشغيل): من غير عميل، وبيتسلّم للمخزن بس. وصفات الوسيط بس بتظهر هنا. */
export function InternalOrderDialog({ onClose, onDone, initial }: { onClose: () => void; onDone: () => void | Promise<void>; initial?: InternalOrderInitial }) {
  const act = useAct();
  const recipes = useQuery((signal) => api.get<Recipe[]>("/production-workflow/recipes?kind=wip", { signal }), []);
  const list = Array.isArray(recipes.data) ? recipes.data : [];
  const [recipeId, setRecipe] = useState(initial ? String(initial.recipeId) : "");
  const [qty, setQty] = useState(initial?.qty ?? "");
  const [unit, setUnit] = useState(() => initial?.unit || t("prd.ord.n.unitDefault"));
  const [lengthM, setLengthM] = useState("");
  const [neededBy, setNeededBy] = useState("");
  const [priority, setPriority] = useState("normal");
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const err = internalOrderError({ recipeId, qty, neededBy });
  const save = async () => {
    const ok = await act.run(async () => {
      await api.post<unknown>("/production-workflow/internal", { bomRecipeId: Number(recipeId), qty: qty.trim(), lengthM: normalizeNumber(lengthM) || undefined, unit: unit.trim() || t("prd.ord.n.unitDefault"), neededBy, priority, notes: notes.trim() || undefined, forOrderId: initial?.forOrderId });
      return true;
    }, t("prd.wip.done"));
    if (ok) await onDone();
  };
  return (
    <Dialog open onClose={onClose} title={t("prd.wip.title")} footer={<><Button variant="ghost" onClick={onClose}>{t("common.cancel")}</Button><Button loading={act.busy} disabled={err !== null} onClick={() => void save()}>{t("prd.wip.save")}</Button></>}>
      <div class="prd-form">
        <p class="prd-muted">{t("prd.wip.text")}</p>
        {recipes.error ? <InlineAlert tone="danger">{t("prd.ord.n.recipesFail")}</InlineAlert> : null}
        {!recipes.loading && !recipes.error && list.length === 0 ? <InlineAlert tone="warn">{t("prd.wip.noRecipes")}</InlineAlert> : null}
        <Field label={t("prd.wip.recipe")} required>
          <Select value={recipeId} options={[{ value: "", label: t("prd.wip.recipePick") }, ...list.map((r) => ({ value: String(r.id), label: r.productCode ? `${r.productName} | ${r.productCode}` : r.productName }))]} onChange={(e) => setRecipe(val(e))} />
        </Field>
        <Field label={t("prd.ord.n.qty")} required error={qty && err === "qty" ? t("prd.ord.n.qtyBad") : undefined}><Input inputMode="decimal" value={qty} onInput={(e) => setQty(val(e))} /></Field>
        <Field label={t("prd.ord.n.unit")}><Input value={unit} onInput={(e) => setUnit(val(e))} /></Field>
        <Field label={t("prd.ord.n.length")} hint={t("prd.ord.n.lengthHint")}><Input inputMode="decimal" value={lengthM} onInput={(e) => setLengthM(val(e))} /></Field>
        <Field label={t("prd.wip.due")} required error={err === "datePast" ? t("prd.wip.datePast") : undefined}><Input type="date" min={cairoToday()} value={neededBy} onInput={(e) => setNeededBy(val(e))} /></Field>
        <Field label={t("prd.ord.n.priority")}><Select value={priority} options={ORDER_PRIORITIES.map((p) => ({ value: p, label: t(`prd.prio.${p}` as CopyKey) }))} onChange={(e) => setPriority(val(e))} /></Field>
        <Field label={t("prd.wip.notes")}><Textarea rows={2} maxLength={1000} value={notes} onInput={(e) => setNotes(val(e))} /></Field>
      </div>
    </Dialog>
  );
}
