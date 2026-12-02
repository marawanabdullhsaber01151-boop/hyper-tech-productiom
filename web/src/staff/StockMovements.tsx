import "../copy/movements";
import { useState } from "preact/hooks";
import { api } from "../admin/api";
import { useQuery } from "../api/hooks";
import { t, type CopyKey } from "../copy";
import { InlineAlert, Select } from "../design/components";
import { MovementsPanel } from "./MovementsPanel";
import type { MvAccess } from "./movementsCore";
import "./Stock.css";

interface WhLite { id: number; name: string; kind: string }
interface WhList { items: WhLite[] }

/**
 * صفحة حركات المخزون. اللي معاه «كل الحركات» (الإدارة العليا ومن تمنحه لهم) بيشوف التجميع بفلتر المخزن والنوع.
 * باقي أدوار المخازن بيختاروا مخزن من مخازنهم ويشوفوا حركاته بس. السيرفر هو اللي بيحكم في الحالتين.
 */
export function StockMovements() {
  const access = useQuery((signal) => api.get<MvAccess>("/stock-movements/access", { signal }), []);
  const whs = useQuery((signal) => api.get<WhList>("/warehouses", { signal }).catch(() => ({ items: [] }) as WhList), []);
  const [pick, setPick] = useState("");
  const a = access.data;
  const list = (Array.isArray(whs.data?.items) ? whs.data!.items : []).filter((w) => w);
  if (access.loading) return <div class="ad-page" />;
  if (access.error || !a || !a.canView) {
    return (
      <div class="ad-page">
        <InlineAlert tone="warn" title={t("mvx.noAccess")}>{t("mvx.noAccess")}</InlineAlert>
      </div>
    );
  }
  if (a.viewAll) {
    return (
      <div class="ad-page">
        <h1 class="ad-title">{t("mvx.title")}</h1>
        <p class="st-login__sub">{t("mvx.sub.all")}</p>
        <MovementsPanel aggregate canReverse={a.canReverse} warehouses={list} />
      </div>
    );
  }
  const cur = list.find((w) => String(w.id) === pick) ?? (list.length === 1 ? list[0] : undefined);
  return (
    <div class="ad-page">
      <h1 class="ad-title">{t("mvx.title")}</h1>
      <p class="st-login__sub">{t("mvx.sub.pick")}</p>
      {!whs.loading && list.length === 0 ? <InlineAlert tone="warn" title={t("mvx.noWh")}>{t("mvx.noWh")}</InlineAlert> : null}
      {list.length > 1 ? (
        <Select
          aria-label={t("mvx.pick")}
          value={cur ? String(cur.id) : ""}
          options={[{ value: "", label: t("mvx.pick") }, ...list.map((w) => ({ value: String(w.id), label: `${w.name} (${t(`mvx.kind.${w.kind}` as CopyKey)})` }))]}
          onChange={(e) => setPick((e.target as HTMLSelectElement).value)}
        />
      ) : null}
      {cur ? <MovementsPanel key={cur.id} warehouseId={cur.id} canReverse={a.canReverse} /> : null}
    </div>
  );
}
