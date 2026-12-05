import "../copy/activity";
import { useEffect, useMemo, useState } from "preact/hooks";
import { useAct } from "../admin/act";
import { api } from "../admin/api";
import { useQuery } from "../api/hooks";
import { t } from "../copy";
import { Button, Checkbox, DataTable, EmptyState, Field, InlineAlert, Input, Select, StatusPill, type Column } from "../design/components";
import { EMPTY_FILTERS, EXPORT_CAP, ONLINE_REFRESH_MS, activityCsvRows, activityQuery, filtersError, mergeRows, onlineKind, searchRows, type ActivityFilters, type ActivityMeta, type ActivityPage, type ActivityRow, type OnlineUser } from "./activityCore";
import { presetRange } from "./oeeCore";
import { buildCsv } from "./salesCore";
import "./Activity.css";

const val = (e: Event) => (e.target as HTMLInputElement).value;

/** سجل النشاط: جدول (الوقت، الموظف، العملية، الوصف) بفلاتر وبحث وتصدير، من سجل التدقيق. للإدارة العليا بس. */
export function Activity() {
  const [f, setF] = useState<ActivityFilters>(EMPTY_FILTERS);
  const [q, setQ] = useState("");
  const bad = filtersError(f);
  const meta = useQuery((signal) => api.get<ActivityMeta>("/activity/meta", { signal }), []);
  const sig = activityQuery(f);
  const first = useQuery((signal) => (bad ? Promise.resolve(undefined) : api.get<ActivityPage>(`/activity${sig}`, { signal })), [sig, bad]);
  const online = useQuery((signal) => api.get<OnlineUser[]>("/activity/online", { signal }), []);
  useEffect(() => {
    const id = setInterval(() => void online.refetch(), ONLINE_REFRESH_MS);
    return () => clearInterval(id);
  }, []);
  const [extra, setExtra] = useState<ActivityRow[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportMsg, setExportMsg] = useState<{ tone: "info" | "warn"; text: string } | null>(null);
  const act = useAct();

  // أي تغيير في الفلاتر أو أول صفحة جديدة بيصفّر الصفحات الإضافية
  useEffect(() => { setExtra([]); setNext(first.data ? first.data.nextBefore : null); }, [first.data]);

  const all = useMemo(() => mergeRows(first.data?.rows ?? [], extra), [first.data, extra]);
  const rows = useMemo(() => searchRows(all, q), [all, q]);
  const more = async () => {
    if (!next) return;
    const page = await act.run(() => api.get<ActivityPage>(`/activity${activityQuery(f, next)}`), undefined);
    if (page) { setExtra((p) => mergeRows(p, page.rows)); setNext(page.nextBefore); }
  };
  const set = (patch: Partial<ActivityFilters>) => setF((p) => ({ ...p, ...patch }));
  const metaOk = meta.data;

  const exportCsv = async () => {
    setExporting(true);
    setExportMsg(null);
    try {
      let acc = mergeRows(first.data?.rows ?? [], extra);
      let cursor = next;
      while (cursor && acc.length < EXPORT_CAP) {
        const page = await api.get<ActivityPage>(`/activity${activityQuery(f, cursor)}`);
        acc = mergeRows(acc, page.rows);
        cursor = page.nextBefore;
      }
      const picked = searchRows(acc, q).slice(0, EXPORT_CAP);
      if (!picked.length) { setExportMsg({ tone: "info", text: t("act.exportEmpty") }); return; }
      const csv = buildCsv([t("act.col.time"), t("act.col.actor"), t("act.section"), t("act.csv.code"), t("act.col.desc")], activityCsvRows(picked, t("act.rejected")));
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
      a.download = `activity-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(a.href);
      if (cursor) setExportMsg({ tone: "info", text: t("act.exportCap", { n: String(EXPORT_CAP) }) });
    } catch {
      setExportMsg({ tone: "warn", text: t("act.exportFail") });
    } finally {
      setExporting(false);
    }
  };

  const columns: Column<ActivityRow>[] = [
    { key: "time", header: t("act.col.time"), cell: (r) => <span class="act-time">{r.whenText}</span>, mobile: "title" },
    { key: "actor", header: t("act.col.actor"), cell: (r) => <span class="act-who">{r.actorName || t("act.system")}</span> },
    {
      key: "op",
      header: t("act.col.op"),
      cell: (r) => (
        <span class="act-op">
          {r.sectionLabel ? <StatusPill tone="neutral">{r.sectionLabel}</StatusPill> : null}
          {r.actionKey ? <span class="act-code">{r.actionKey}</span> : null}
        </span>
      ),
      mobile: "hide",
    },
    { key: "desc", header: t("act.col.desc"), cell: (r) => <>{r.sentence} {r.rejected ? <StatusPill tone="danger">{t("act.rejected")}</StatusPill> : null}</> },
  ];

  return (
    <div class="ad-page">
      <div>
        <h1 class="ad-title">{t("act.title")}</h1>
        <p class="st-login__sub">{t("act.subtitle")}</p>
      </div>
      <section class="act-online" aria-label={t("act.online.title", { n: online.data?.length ?? 0 })}>
        <strong>{t("act.online.title", { n: online.data?.length ?? 0 })}</strong>
        {online.error ? <InlineAlert tone="warn">{t("act.online.fail")}</InlineAlert> : null}
        {!online.loading && !online.error && !(online.data?.length) ? <span class="act-muted">{t("act.online.none")}</span> : null}
        {(online.data ?? []).map((u) => (
          <span key={u.userId} class="act-chip" title={u.roleLabel}>
            <span class="act-dot" aria-hidden="true" />
            {u.name} · {onlineKind(u.minutesAgo) === "now" ? t("act.online.now") : t("act.online.ago", { n: u.minutesAgo })}
          </span>
        ))}
      </section>
      {meta.error ? <InlineAlert tone="warn">{t("act.metaFail")}</InlineAlert> : null}
      <div class="act-card">
        <div class="act-toolbar">
          <Field label={t("act.from")}><Input type="date" value={f.from} onInput={(e) => set({ from: val(e) })} /></Field>
          <Field label={t("act.to")}><Input type="date" value={f.to} onInput={(e) => set({ to: val(e) })} /></Field>
          <Field label={t("act.actor")}>
            <Select value={f.actorId} onChange={(e) => set({ actorId: val(e) })} options={[{ value: "", label: t("act.actorAll") }, ...(metaOk?.actors ?? []).map((a) => ({ value: String(a.id), label: `${a.name} (${a.roleLabel})` }))]} />
          </Field>
          <Field label={t("act.section")}>
            <Select value={f.section} onChange={(e) => set({ section: val(e) })} options={[{ value: "", label: t("act.sectionAll") }, ...(metaOk?.sections ?? []).map((s) => ({ value: s.id, label: s.label }))]} />
          </Field>
          <Field label={t("act.search")} class="act-grow"><Input value={q} placeholder={t("act.searchPh")} onInput={(e) => setQ(val(e))} /></Field>
          <div class="act-actions">
            <Button variant="secondary" loading={exporting} disabled={!all.length} onClick={() => void exportCsv()}>{exporting ? t("act.exporting") : t("act.export")}</Button>
          </div>
        </div>
        <div class="act-toolbar">
          <div class="act-presets">
            <Button size="sm" variant="ghost" onClick={() => set({ ...presetRange("today") })}>{t("act.preset.today")}</Button>
            <Button size="sm" variant="ghost" onClick={() => set({ ...presetRange("week") })}>{t("act.preset.week")}</Button>
            <Button size="sm" variant="ghost" onClick={() => set({ from: "", to: "" })}>{t("act.preset.all")}</Button>
          </div>
          <Checkbox label={t("act.views")} checked={f.includeViews} onChange={(e) => set({ includeViews: (e.target as HTMLInputElement).checked })} />
          <span class="act-muted">{t("act.found", { n: String(rows.length) })}</span>
        </div>
      </div>
      {bad ? <InlineAlert tone="warn">{t("act.rangeBad")}</InlineAlert> : null}
      {first.error ? <InlineAlert tone="warn">{t("act.loadFail")}</InlineAlert> : null}
      {exportMsg ? <InlineAlert tone={exportMsg.tone}>{exportMsg.text}</InlineAlert> : null}
      <DataTable
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        caption={t("act.title")}
        loading={first.loading}
        empty={<EmptyState title={t("act.empty")} description={(first.data?.hidden ?? 0) > 0 ? t("act.emptyHidden", { n: String(first.data?.hidden) }) : first.data?.scanned === 0 ? t("act.emptyNone") : undefined} compact />}
      />
      {next ? <div><Button variant="secondary" loading={act.busy} onClick={() => void more()}>{t("act.more")}</Button></div> : null}
      {q.trim() ? <p class="act-muted">{t("act.searchNote")}</p> : null}
      <p class="act-muted">{t("act.note")}</p>
    </div>
  );
}
