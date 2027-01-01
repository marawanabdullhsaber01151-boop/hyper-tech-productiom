import "../copy/engineering";
import { useEffect, useState } from "preact/hooks";
import { api } from "../admin/api";
import { useQuery } from "../api/hooks";
import { t } from "../copy";
import { Button, Checkbox, Field, InlineAlert, Input, StatusPill } from "../design/components";
import { lengthsToText, parseLengths } from "./recipePortalCore";

type Act = { run: <T>(fn: () => Promise<T>, okMsg: string) => Promise<T | undefined>; busy: boolean };

/** علامة «يظهر في البوابة» + الأطوال المتاحة للعميل (ADR 0091). الوسيط داخلي فمفيش تحكم له. */
export function RecipePortalPanel({ recipeId, visible, internal, canEdit, act, onChanged }: { recipeId: number; visible: boolean; internal: boolean; canEdit: boolean; act: Act; onChanged: () => void | Promise<void> }) {
  const lengths = useQuery((signal) => api.get<string[]>(`/bom/${recipeId}/lengths`, { signal }), [recipeId]);
  const [text, setText] = useState("");
  useEffect(() => { if (Array.isArray(lengths.data)) setText(lengthsToText(lengths.data)); }, [lengths.data]);
  const parsed = parseLengths(text);

  if (internal) return <InlineAlert tone="info">{t("rcp.portal.internal")}</InlineAlert>;
  const toggle = async (on: boolean) => {
    const ok = await act.run(async () => { await api.patch<unknown>(`/bom/${recipeId}`, { portalVisible: on }); return true; }, on ? t("rcp.portal.shown") : t("rcp.portal.hidden"));
    if (ok) await onChanged();
  };
  const save = async () => {
    if (!parsed.ok) return;
    const ok = await act.run(async () => { await api.put<unknown>(`/bom/${recipeId}/lengths`, { lengths: parsed.lengths }); return true; }, t("rcp.portal.saved"));
    if (ok) await lengths.refetch();
  };
  return (
    <section class="eng-stack" aria-label={t("rcp.portal.title")}>
      <div class="eng-toolbar">
        <h3 class="eng-h">{t("rcp.portal.title")}</h3>
        <StatusPill tone={visible ? "success" : "neutral"}>{visible ? t("rcp.portal.on") : t("rcp.portal.off")}</StatusPill>
      </div>
      <Checkbox label={t("rcp.portal.visible")} hint={t("rcp.portal.hint")} checked={visible} disabled={!canEdit || act.busy} onChange={(e) => void toggle((e.target as HTMLInputElement).checked)} />
      <Field label={t("rcp.portal.lengths")} hint={t("rcp.portal.lengthsHint")} error={parsed.ok ? undefined : t("rcp.portal.lengthsBad", { bad: parsed.bad })}>
        <Input dir="ltr" inputMode="decimal" value={text} disabled={!canEdit} onInput={(e) => setText((e.target as HTMLInputElement).value)} />
      </Field>
      {canEdit ? <div class="eng-actions"><Button size="sm" loading={act.busy} disabled={!parsed.ok} onClick={() => void save()}>{t("rcp.portal.save")}</Button></div> : null}
    </section>
  );
}
