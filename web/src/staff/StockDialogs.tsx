import "../copy/warehouses";
import "../copy/inv";
import "../copy/sales";
import { useMemo, useState } from "preact/hooks";
import { api } from "../admin/api";
import { useAct } from "../admin/act";
import { useQuery } from "../api/hooks";
import { t, type CopyKey } from "../copy";
import { Button, ConfirmDialog, Dialog, Drawer, Field, InlineAlert, Input, Select, Skeleton, StatusPill, useToast } from "../design/components";
import { Pencil, Plus, Minus, ClipboardList, Printer, Trash } from "../design/icons";
import { formatDateTime, formatNumber } from "../lib/format";
import { adjustmentFor, fillPct, moveError, reorderQty, stockValue, type Movement, type StockItem } from "./stockCore";
import { printItemReport } from "./stockPrint";
import { normNum } from "./salesCore";
import { EMPTY_PRICE, effectivePrice, isAltUnit, parseEntryCost, parseEntryUnits, priceInUnit, previewStockQty, qtyInUnit, stockPriceOf, totalFromPrice, type EntryUnit, type PriceInput } from "./entryUnitCore";
import { WarehousePick } from "./WarehousePick";

const CATS = ["raw_material", "wip", "finished_good"] as const;
const unitOf = (i: Pick<StockItem, "unit">) => i.unit ?? "";
const fmt = (v: string | number) => formatNumber(Number(v) || 0);
const val = (e: Event) => (e.target as HTMLInputElement).value;
const fmtP = (v: string) => new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 }).format(Number(v) || 0);

/** حالة الصنف (نفس منطق الشاشة الرئيسية) — اتكرر هنا عشان نتجنب import دائري. */
export function itemState(i: Pick<StockItem, "qty" | "minQty">): "out" | "low" | "ok" {
  const q = Number(i.qty);
  const m = Number(i.minQty);
  if (!(q > 0)) return "out";
  if (m > 0 && q <= m) return "low";
  return "ok";
}

/** اختيار وحدة الإدخال + معاينة التحويل (U6). مبيظهرش لو الصنف مالوش وحدة بديلة. */
function EntryUnitPick({ units, value, onChange, qty, stockUnit }: { units: EntryUnit[]; value: string; onChange: (v: string) => void; qty: string; stockUnit: string }) {
  if (units.length < 2) return null;
  const chosen = value || units[0]!.unit;
  const alt = isAltUnit(units, chosen);
  const per = units.find((u) => u.unit === chosen)?.stockPerUnit;
  const pv = alt && per ? previewStockQty(normNum(qty), per) : null;
  return (
    <>
      <Field label={t("inv.unit.entry")}>
        <Select value={chosen} options={units.map((u) => ({ value: u.unit, label: u.unit }))} onChange={(e) => onChange((e.target as HTMLSelectElement).value)} />
      </Field>
      {alt ? <p class="inv-preview">{pv !== null ? t("inv.unit.preview", { q: fmt(pv), unit: stockUnit }) : t("inv.unit.hint", { unit: stockUnit })}</p> : null}
    </>
  );
}

/** سعر الإدخال (U7): سعر وحدة الإدخال أو الإجمالي (واحد منهم والتاني بيتحسب) + سعر كل وحدة + الكمية والقيمة. اختياري. */
function EntryPricePanel({ units, stockUnit, unit, qty, value, onChange, showErr }: { units: EntryUnit[]; stockUnit: string; unit: string; qty: string; value: PriceInput; onChange: (p: PriceInput) => void; showErr?: boolean }) {
  const list: EntryUnit[] = units.length > 1 ? units : [{ unit: stockUnit, stockPerUnit: "1.000000" }];
  const chosen = unit || list[0]!.unit;
  const per = list.find((u) => u.unit === chosen)?.stockPerUnit ?? "1.000000";
  const q = normNum(qty);
  const eff = effectivePrice(value, q);
  const typed = value.src === "price" ? value.price.trim() : value.total.trim();
  const bad = typed !== "" && (value.src === "price" ? !/^\d+(?:\.\d{1,4})?$/.test(normNum(typed)) : !/^\d+(?:\.\d{1,2})?$/.test(normNum(typed)));
  const shownPrice = value.src === "price" ? value.price : eff ?? "";
  const shownTotal = value.src === "total" ? value.total : eff ? totalFromPrice(eff, q) ?? "" : "";
  const sp = eff ? stockPriceOf(eff, per) : null;
  const stockQty = previewStockQty(q, per);
  const totalV = eff ? totalFromPrice(eff, q) : null;
  return (
    <>
      <Field label={t("inv.price.unit", { unit: chosen })} optional hint={t("inv.price.hint")} error={showErr && bad ? t("inv.price.err") : null}>
        <Input inputMode="decimal" value={shownPrice} onInput={(e) => onChange({ src: "price", price: normNum(val(e)), total: "" })} />
      </Field>
      <Field label={t("inv.price.total")} optional>
        <Input inputMode="decimal" value={shownTotal} onInput={(e) => onChange({ src: "total", price: "", total: normNum(val(e)) })} />
      </Field>
      {sp ? (
        <div class="inv-preview">
          {list.map((u) => {
            const p = priceInUnit(sp, u.stockPerUnit);
            return p ? <div key={u.unit}>{t("inv.price.row", { unit: u.unit, p: fmtP(p) })}</div> : null;
          })}
          {stockQty !== null && totalV !== null
            ? <div>{stockUnit && chosen !== stockUnit ? t("inv.price.sumAlt", { q: fmt(q), unit: chosen, s: fmt(stockQty), su: stockUnit, v: fmtP(totalV) }) : t("inv.price.sum", { q: fmt(stockQty), unit: stockUnit, v: fmtP(totalV) })}</div>
            : null}
        </div>
      ) : null}
    </>
  );
}

const priceBad = (p: PriceInput): boolean => {
  const typed = p.src === "price" ? p.price.trim() : p.total.trim();
  return typed !== "" && (p.src === "price" ? !/^\d+(?:\.\d{1,4})?$/.test(typed) : !/^\d+(?:\.\d{1,2})?$/.test(typed));
};

/* ---------- حركة يدوية: استلام / صرف ---------- */
export function MovementDialog({ item, type, onClose, onDone }: { item: StockItem; type: "in" | "out"; onClose: () => void; onDone: () => void }) {
  const act = useAct();
  const [qty, setQty] = useState("");
  const [reason, setReason] = useState("");
  const [wh, setWh] = useState("");
  const [tried, setTried] = useState(false);
  const [eu, setEu] = useState("");
  const [pr, setPr] = useState<PriceInput>(EMPTY_PRICE);
  const unitsQ = useQuery((signal) => api.get<unknown>(`/inventory/${item.id}/entry-units`, { signal }), [item.id]);
  const units = useMemo(() => parseEntryUnits(unitsQ.data), [unitsQ.data]);
  // الأسعار بتظهر لمن يشوف سعر الصنف بس، وفي الاستلام بس
  const canPrice = type === "in" && item.unitPrice !== undefined;
  const alt = isAltUnit(units, eu);
  const altPer = units.find((u) => u.unit === eu)?.stockPerUnit;
  // الكمية بوحدة المخزون (للمراجعة والرصيد بعد الحركة)؛ لو الإدخال غلط بنسيبه عشان رسالة الخطأ تظهر
  const stockQty = alt && altPer ? previewStockQty(normNum(qty), altPer) ?? qty : qty;
  const cur = Number(item.qty) || 0;
  const err = moveError(type, stockQty, cur, reason) ?? (canPrice && priceBad(pr) ? "price" : null);
  const after = (() => {
    const q = Number(normNum(stockQty));
    if (!(q > 0)) return null;
    return Math.round((type === "in" ? cur + q : cur - q) * 1000) / 1000;
  })();
  const save = async () => {
    setTried(true);
    if (err) return;
    const q = normNum(qty);
    const ok = await act.run(
      async () => {
        await api.post("/stock-movements", { inventoryItemId: item.id, movementType: type, qty: q, referenceType: "adjustment", notes: reason.trim(), ...(alt ? { unit: eu } : {}), ...(canPrice && effectivePrice(pr, q) ? { unitPrice: effectivePrice(pr, q) } : {}), ...(wh ? { warehouseId: Number(wh) } : {}) });
        return true;
      },
      t(type === "in" ? "inv.move.done.in" : "inv.move.done.out", alt ? { q: fmt(normNum(stockQty)), unit: unitOf(item) } : { q: fmt(q), unit: unitOf(item) }),
    );
    if (ok) onDone();
  };
  return (
    <Dialog
      open
      size="sm"
      onClose={onClose}
      title={t(type === "in" ? "inv.move.title.in" : "inv.move.title.out", { name: item.name })}
      description={t("inv.move.desc", { q: fmt(item.qty), unit: unitOf(item), r: fmt(item.reservedQty ?? 0) })}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t("common.cancel")}</Button>
          <Button loading={act.busy} onClick={() => void save()}>{t("inv.move.save")}</Button>
        </>
      }
    >
      <div class="inv-form">
        <EntryUnitPick units={units} value={eu} onChange={setEu} qty={qty} stockUnit={unitOf(item)} />
        <Field label={t("inv.move.qty")} required error={tried && err === "qty" ? t("inv.move.err.qty") : tried && err === "insufficient" ? t("inv.move.err.insufficient", { q: fmt(cur) }) : null}>
          <Input inputMode="decimal" value={qty} onInput={(e) => setQty(val(e))} />
        </Field>
        {canPrice ? <EntryPricePanel units={units} stockUnit={unitOf(item)} unit={eu} qty={qty} value={pr} onChange={setPr} showErr={tried} /> : null}
        <WarehousePick category={item.category} value={wh} onChange={setWh} />
        <Field label={t("inv.move.reason")} required hint={t("inv.move.reason.hint")} error={tried && err === "reason" ? t("inv.move.err.reason") : null}>
          <Input value={reason} onInput={(e) => setReason(val(e))} />
        </Field>
        {after !== null ? <p class={`inv-preview${after < 0 ? " is-bad" : ""}`}>{t("inv.move.preview", { q: fmt(after), unit: unitOf(item) })}</p> : null}
      </div>
    </Dialog>
  );
}

/* ---------- جرد ---------- */
export function CountDialog({ item, onClose, onDone }: { item: StockItem; onClose: () => void; onDone: () => void }) {
  const act = useAct();
  const [counted, setCounted] = useState("");
  const [tried, setTried] = useState(false);
  const cur = Number(item.qty) || 0;
  const adj = adjustmentFor(cur, counted);
  const bad = counted.trim() !== "" && !/^\d+(?:\.\d{1,3})?$/.test(normNum(counted));
  const save = async () => {
    setTried(true);
    if (counted.trim() === "" || bad) return;
    if (!adj) {
      onClose();
      return;
    }
    const ok = await act.run(
      async () => {
        await api.post("/stock-movements", { inventoryItemId: item.id, movementType: adj.type, qty: adj.qty, referenceType: "adjustment", notes: t("inv.count.reason", { q: fmt(normNum(counted)) }) });
        return true;
      },
      t("inv.count.done"),
    );
    if (ok) onDone();
  };
  const diff = adj ? t(adj.type === "in" ? "inv.count.diff.in" : "inv.count.diff.out", { q: fmt(adj.qty) }) : counted.trim() !== "" && !bad ? t("inv.count.diff.none") : null;
  return (
    <Dialog
      open
      size="sm"
      onClose={onClose}
      title={t("inv.count.title", { name: item.name })}
      description={t("inv.count.desc")}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t("common.cancel")}</Button>
          <Button loading={act.busy} onClick={() => void save()}>{t("inv.count.save")}</Button>
        </>
      }
    >
      <div class="inv-form">
        <p class="inv-preview">{t("inv.count.current", { q: fmt(cur), unit: unitOf(item) })}</p>
        <Field label={t("inv.count.actual")} required error={tried && (bad || counted.trim() === "") ? t("inv.count.err") : null}>
          <Input inputMode="decimal" value={counted} onInput={(e) => setCounted(val(e))} />
        </Field>
        {diff ? <p class={`inv-preview${adj?.type === "out" ? " is-bad" : ""}`}>{diff}</p> : null}
      </div>
    </Dialog>
  );
}

/* ---------- إضافة / تعديل صنف ---------- */
interface LinkOpt {
  id: number;
  code: string;
  name: string;
  itemType: string;
  baseUnit: string | null;
  minStock: string | null;
  category: string;
  units?: unknown;
}

export interface SupplierOpt {
  id: number;
  name: string;
}

export function ItemEditor({ item, suppliers, onClose, onSaved }: { item?: StockItem; suppliers: SupplierOpt[]; onClose: () => void; onSaved: () => void }) {
  const editing = !!item;
  const act = useAct();
  const links = useQuery((signal) => (editing ? Promise.resolve([] as LinkOpt[]) : api.get<LinkOpt[]>("/inventory/link-options", { signal })), []);
  const linked = !!item?.foundationItemId;
  const [pick, setPick] = useState("");
  const [name, setName] = useState(item?.name ?? "");
  const [code, setCode] = useState(item?.code ?? "");
  const [unit, setUnit] = useState(item?.unit ?? "");
  const [cat, setCat] = useState(item?.category ?? "raw_material");
  const [qty0, setQty0] = useState("");
  const [eu0, setEu0] = useState("");
  const [pr0, setPr0] = useState<PriceInput>(EMPTY_PRICE);
  const [min, setMin] = useState(item ? String(Number(item.minQty) || 0) : "0");
  const [price, setPrice] = useState(item?.unitPrice !== undefined ? String(Number(item.unitPrice) || 0) : "0");
  const [supplier, setSupplier] = useState(item?.supplierId ? String(item.supplierId) : "");
  const [lead, setLead] = useState(item?.leadDays ? String(item.leadDays) : "");
  const [tried, setTried] = useState(false);

  const opts = useMemo(() => (links.data ?? []).map((l) => ({ value: String(l.id), label: `${l.code} — ${l.name}` })), [links.data]);
  const choose = (v: string) => {
    setPick(v);
    const l = (links.data ?? []).find((x) => String(x.id) === v);
    if (!l) return;
    setName(l.name);
    setCode(l.code);
    setUnit(l.baseUnit ?? "");
    setCat(l.category);
    setMin(String(Number(l.minStock) || 0));
    setEu0("");
    setPr0(EMPTY_PRICE);
  };
  const picked = (links.data ?? []).find((x) => String(x.id) === pick);
  const units0 = useMemo(() => parseEntryUnits(picked?.units), [picked]);
  const alt0 = isAltUnit(units0, eu0);
  const per0 = units0.find((u) => u.unit === eu0)?.stockPerUnit;
  const okNum = (s: string) => /^\d+(?:\.\d{1,3})?$/.test(normNum(s));
  const errs = {
    link: !editing && !pick,
    name: !name.trim(),
    min: !okNum(min),
    price: editing ? !okNum(price) : priceBad(pr0),
    qty0: !editing && qty0.trim() !== "" && !okNum(qty0),
    lead: lead.trim() !== "" && !/^\d{1,3}$/.test(normNum(lead)),
  };
  const invalid = Object.values(errs).some(Boolean);
  const save = async () => {
    setTried(true);
    if (invalid) return;
    const ok = await act.run(
      async () => {
        if (editing) {
          const body: Record<string, unknown> = { unitPrice: normNum(price), category: cat, supplierId: supplier ? Number(supplier) : null, leadDays: lead.trim() ? Number(normNum(lead)) : null };
          // الاسم والكود والوحدة والحد الأدنى للصنف المربوط بتتعدّل من «البيانات الأساسية» بس (ADR 0078)
          if (!linked) Object.assign(body, { minQty: normNum(min), name: name.trim(), code: code.trim() || null, unit: unit.trim() || null });
          await api.patch(`/inventory/${item!.id}`, body);
        } else {
          const created = await api.post<{ id: number }>("/inventory", {
            name: name.trim(),
            code: code.trim() || null,
            unit: unit.trim() || null,
            category: cat,
            minQty: normNum(min),
            unitPrice: effectivePrice(pr0, normNum(qty0)) ?? "0",
            ...(alt0 && per0 ? { priceUnit: eu0 } : {}),
            foundationItemId: Number(pick),
            supplierId: supplier ? Number(supplier) : null,
            leadDays: lead.trim() ? Number(normNum(lead)) : null,
          });
          const open = normNum(qty0);
          if (open && Number(open) > 0) {
            await api.post("/stock-movements", { inventoryItemId: created.id, movementType: "in", qty: open, referenceType: "adjustment", notes: t("inv.ed.opening"), ...(alt0 && per0 ? { unit: eu0 } : {}), ...(effectivePrice(pr0, open) ? { unitPrice: effectivePrice(pr0, open) } : {}) });
          }
        }
        return true;
      },
      t(editing ? "inv.ed.updated" : "inv.ed.created"),
    );
    if (ok) onSaved();
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={editing ? t("inv.ed.title.edit", { name: item!.name }) : t("inv.ed.title.new")}
      description={editing ? (linked ? t("inv.ed.locked") : undefined) : t("inv.ed.desc.new")}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t("common.cancel")}</Button>
          <Button loading={act.busy} onClick={() => void save()}>{t("inv.ed.save")}</Button>
        </>
      }
    >
      <div class="inv-form">
        {!editing ? (
          <>
            {links.error ? <InlineAlert tone="danger">{t("inv.ed.link.err")}</InlineAlert> : null}
            {!links.loading && !links.error && opts.length === 0 ? <InlineAlert tone="info">{t("inv.ed.link.none")}</InlineAlert> : null}
            <Field label={t("inv.ed.link")} required error={tried && errs.link ? t("inv.ed.err.link") : null}>
              <Select value={pick} placeholder={t("inv.ed.link.pick")} options={opts} onChange={(e) => choose((e.target as HTMLSelectElement).value)} />
            </Field>
          </>
        ) : null}
        {linked || !editing ? <p class="inv-muted">{t("inv.ed.ownedHint")}</p> : null}
        <div class="inv-grid">
          <Field label={t("inv.ed.name")} required disabled={editing ? linked : true} error={tried && errs.name ? t("inv.ed.err.name") : null}>
            <Input value={name} onInput={(e) => setName(val(e))} />
          </Field>
          <Field label={t("inv.ed.code")} disabled={editing ? linked : true}>
            <Input value={code} onInput={(e) => setCode(val(e))} />
          </Field>
          <Field label={t("inv.ed.unit")} disabled={editing ? linked : true}>
            <Input value={unit} onInput={(e) => setUnit(val(e))} />
          </Field>
          <Field label={t("inv.ed.cat")}>
            <Select value={cat} options={CATS.map((c) => ({ value: c, label: t(`staff.stock.cat.${c}` as CopyKey) }))} onChange={(e) => setCat((e.target as HTMLSelectElement).value)} />
          </Field>
          <Field label={t("inv.ed.min")} disabled={linked || !editing} error={tried && errs.min ? t("inv.ed.err.num") : null}>
            <Input inputMode="decimal" value={min} onInput={(e) => setMin(val(e))} />
          </Field>
          {editing ? (
            <Field label={t("inv.ed.price")} error={tried && errs.price ? t("inv.ed.err.num") : null}>
              <Input inputMode="decimal" value={price} onInput={(e) => setPrice(val(e))} />
            </Field>
          ) : null}
          <Field label={t("inv.ed.supplier")} optional>
            <Select value={supplier} placeholder={t("inv.ed.supplier.none")} options={suppliers.map((x) => ({ value: String(x.id), label: x.name }))} onChange={(e) => setSupplier((e.target as HTMLSelectElement).value)} />
          </Field>
          <Field label={t("inv.ed.lead")} optional error={tried && errs.lead ? t("inv.ed.err.num") : null}>
            <Input inputMode="numeric" value={lead} onInput={(e) => setLead(val(e))} />
          </Field>
          {!editing ? (
            <>
              <EntryUnitPick units={units0} value={eu0} onChange={setEu0} qty={qty0} stockUnit={unit} />
              <Field label={t("inv.ed.qty0")} optional error={tried && errs.qty0 ? t("inv.ed.err.num") : null}>
                <Input inputMode="decimal" value={qty0} onInput={(e) => setQty0(val(e))} />
              </Field>
              {pick ? <EntryPricePanel units={units0} stockUnit={unit} unit={eu0} qty={qty0} value={pr0} onChange={setPr0} showErr={tried} /> : null}
              {pick && units0.length < 2 ? <p class="inv-muted">{t("inv.unit.add")}</p> : null}
            </>
          ) : null}
        </div>
      </div>
    </Dialog>
  );
}

/* ---------- تفاصيل الصنف (Drawer) ---------- */
export interface Usage {
  supplier: { id: number; name: string } | null;
  leadDays: number | null;
  recipes: Array<{ recipeId: number; productName: string; unit: string | null; qty?: string }>;
  production: Array<{ id: number; orderNumber: string; productName: string; qty: string; status: string }>;
}

export interface ItemDrawerProps {
  item: StockItem;
  supplierName: string | null;
  onClose: () => void;
  onIn: () => void;
  onOut: () => void;
  onCount: () => void;
  onEdit: () => void;
  onDeleted: () => void;
  canDelete: boolean;
}

export function ItemDrawer({ item, supplierName, onClose, onIn, onOut, onCount, onEdit, onDeleted, canDelete }: ItemDrawerProps) {
  const act = useAct();
  const toast = useToast();
  const [del, setDel] = useState(false);
  const usage = useQuery((signal) => api.get<Usage>(`/inventory/${item.id}/usage`, { signal }), [item.id]);
  // مسار مخصوص لدرج الصنف (/stock-movements بقى للتجميع، وشكله {items,next} ومحجوز للإدارة).
  const recent = useQuery((signal) => api.get<{ items: Movement[] }>(`/inventory/${item.id}/recent-movements`, { signal }), [item.id, item.qty]);
  const recentRows = recent.data?.items ?? [];
  // U7: السعر والرصيد بكل وحدة من وحدات الصنف (لمن يشوف السعر بس؛ لو الطلب اترفض بنسيبه فاضي)
  const priced = item.unitPrice !== undefined;
  const uq = useQuery((signal) => (priced ? api.get<unknown>(`/inventory/${item.id}/entry-units`, { signal }) : Promise.resolve(null)), [item.id, item.qty]);
  const uUnits = parseEntryUnits(uq.data);
  const uCost = parseEntryCost(uq.data);
  const s = itemState(item);
  const v = stockValue(item);
  const need = reorderQty(Number(item.qty), Number(item.minQty));
  const pct = fillPct(Number(item.qty), Number(item.minQty));
  const sup = usage.data?.supplier?.name ?? supplierName;
  const lead = usage.data?.leadDays ?? item.leadDays ?? null;
  const print = () => {
    const ok = printItemReport({ item, supplier: sup, leadDays: lead, recipes: (usage.data?.recipes ?? []).map((x) => x.productName), moves: recentRows });
    if (!ok) toast({ tone: "warn", message: t("sales.print.blocked") });
  };
  const doDelete = async () => {
    const ok = await act.run(
      async () => {
        await api.delete<unknown>(`/inventory/${item.id}`);
        return true;
      },
      t("inv.deleted"),
    );
    if (!ok) return;
    setDel(false);
    onDeleted();
  };
  return (
    <>
      <Drawer
        open
        onClose={onClose}
        title={item.name}
        footer={
          <div class="inv-foot">
            <Button icon={Plus} onClick={onIn}>{t("inv.act.in")}</Button>
            <Button variant="secondary" icon={Minus} onClick={onOut} disabled={!(Number(item.qty) > 0)}>{t("inv.act.out")}</Button>
            <Button variant="secondary" icon={ClipboardList} onClick={onCount}>{t("inv.act.count")}</Button>
            <Button variant="secondary" icon={Pencil} onClick={onEdit}>{t("inv.act.edit")}</Button>
            <Button variant="secondary" icon={Printer} onClick={print}>{t("inv.act.print")}</Button>
            {canDelete ? <Button variant="ghost" icon={Trash} onClick={() => setDel(true)}>{t("inv.act.delete")}</Button> : null}
          </div>
        }
      >
        <div class="inv-detail">
          <div class="inv-detail__pills">
            <StatusPill tone={s === "out" ? "danger" : s === "low" ? "warn" : "success"}>{t(`staff.stock.status.${s}` as CopyKey)}</StatusPill>
            <StatusPill tone="neutral">{t(`staff.stock.cat.${item.category}` as CopyKey)}</StatusPill>
            {item.code ? <StatusPill tone="neutral">{item.code}</StatusPill> : null}
          </div>
          {s === "out" ? <InlineAlert tone="danger">{t("inv.out.note")}</InlineAlert> : null}
          {s === "low" ? <InlineAlert tone="warn">{t("inv.low.note", { q: fmt(item.qty), m: fmt(item.minQty) })}</InlineAlert> : null}
          <div class="inv-level">
            <div class="inv-level__top"><strong>{fmt(item.qty)} {unitOf(item)}</strong><span class="inv-muted">{t("inv.drawer.level.of", { m: fmt(item.minQty) })}</span></div>
            <div class="inv-bar-bg" role="img" aria-label={t("inv.drawer.level")}><div class={`inv-bar-fill is-${s}`} style={{ inlineSize: `${pct}%` }} /></div>
          </div>
          {need > 0 ? <InlineAlert tone="info">{sup ? t("inv.reorder", { q: fmt(need), unit: unitOf(item), supplier: sup }) : t("inv.reorder.nosup", { q: fmt(need), unit: unitOf(item) })}</InlineAlert> : null}
          <dl class="inv-facts">
            <div><dt>{t("inv.drawer.qty")}</dt><dd>{fmt(item.qty)} {unitOf(item)}</dd></div>
            <div><dt>{t("inv.drawer.reserved")}</dt><dd>{fmt(item.reservedQty ?? 0)}</dd></div>
            <div><dt>{t("inv.drawer.avail")}</dt><dd>{fmt(item.availableQty)}</dd></div>
            <div><dt>{t("inv.drawer.min")}</dt><dd>{fmt(item.minQty)}</dd></div>
            {item.unitPrice !== undefined ? <div><dt>{t("inv.drawer.price")}</dt><dd>{fmt(item.unitPrice)}</dd></div> : null}
            {v !== null ? <div><dt>{t("inv.drawer.value")}</dt><dd>{fmt(v)}</dd></div> : null}
            <div><dt>{t("inv.drawer.supplier")}</dt><dd>{sup ?? "—"}</dd></div>
            <div><dt>{t("inv.drawer.lead")}</dt><dd>{lead ? t("inv.drawer.lead.days", { n: lead }) : "—"}</dd></div>
          </dl>
          {uUnits.length > 1 && uCost ? (
            <>
              <h3 class="inv-h">{t("inv.drawer.unitPrices")}</h3>
              <dl class="inv-facts">
                {uUnits.map((u) => {
                  const p = priceInUnit(uCost, u.stockPerUnit);
                  const q = qtyInUnit(String(item.qty), u.stockPerUnit);
                  return p && q ? <div key={u.unit}><dt>{u.unit}</dt><dd>{t("inv.drawer.unitRow", { p: fmtP(p), q: fmt(q) })}</dd></div> : null;
                })}
              </dl>
            </>
          ) : null}
          <h3 class="inv-h">{t("inv.usage.bom")}</h3>
          {usage.loading && !usage.data ? <Skeleton lines={2} /> : null}
          {usage.error ? <InlineAlert tone="warn">{t("inv.usage.err")}</InlineAlert> : null}
          {usage.data && usage.data.recipes.length === 0 ? <p class="inv-muted">{t("inv.usage.bom.none")}</p> : null}
          <ul class="inv-recent">
            {(usage.data?.recipes ?? []).map((r) => (
              <li key={r.recipeId}>
                <strong>{r.productName}</strong>
                {r.qty !== undefined ? <span class="inv-muted">{fmt(r.qty)} {r.unit ?? ""}</span> : null}
              </li>
            ))}
          </ul>
          <h3 class="inv-h">{t("inv.usage.prod")}</h3>
          {usage.data && usage.data.production.length === 0 ? <p class="inv-muted">{t("inv.usage.prod.none")}</p> : null}
          <ul class="inv-recent">
            {(usage.data?.production ?? []).map((p) => (
              <li key={p.id}>
                <strong>{p.orderNumber}</strong>
                <span>{p.productName}</span>
                <StatusPill tone="brand">{t(`inv.usage.${p.status}` as CopyKey)}</StatusPill>
                <span class="inv-muted">{fmt(p.qty)}</span>
              </li>
            ))}
          </ul>
          <h3 class="inv-h">{t("inv.drawer.recent")}</h3>
          {recent.loading && !recent.data ? <Skeleton lines={3} /> : null}
          {recent.error ? <InlineAlert tone="danger">{t("inv.drawer.err")}</InlineAlert> : null}
          {recent.data && recentRows.length === 0 ? <p class="inv-muted">{t("inv.drawer.recent.none")}</p> : null}
          <ul class="inv-recent">
            {recentRows.slice(0, 8).map((m) => (
              <li key={m.id}>
                <StatusPill tone={m.movementType === "in" ? "success" : "warn"}>{t(m.movementType === "in" ? "inv.mv.type.in" : "inv.mv.type.out")}</StatusPill>
                <strong>{fmt(m.qty)}</strong>
                <span class="inv-muted">{m.notes ?? ""}</span>
                <time class="inv-muted">{formatDateTime(m.createdAt)}</time>
              </li>
            ))}
          </ul>
        </div>
      </Drawer>
      <ConfirmDialog open={del} danger loading={act.busy} onClose={() => setDel(false)} onConfirm={() => void doDelete()} title={t("inv.del.title", { name: item.name })} description={t("inv.del.desc")} confirmLabel={t("inv.act.delete")} />
    </>
  );
}
