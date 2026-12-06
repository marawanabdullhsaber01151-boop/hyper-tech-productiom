import "../copy/feedback";
import { useEffect, useState } from "preact/hooks";
import { useAct } from "../admin/act";
import { api } from "../admin/api";
import { useQuery } from "../api/hooks";
import { navigate } from "../app/router";
import { t, type CopyKey } from "../copy";
import { Button, DataTable, EmptyState, InlineAlert, StatusPill, type Column } from "../design/components";
import { StarsView } from "../design/StarRating";
import { formatDate, formatDateTime, formatNumber } from "../lib/format";
import { FOLLOWUP_TONE, barPct, mergeFeedback, type FeedbackPage, type FeedbackRow } from "./orderFeedbackCore";
import "./OrderFeedback.css";

type Mode = "all" | "low";

/** شكاوى وتقييمات العملاء بعد التسليم: ملخص وتوزيع وجدول، ومتابعة الاتصال بتتحسب من المهمة المربوطة. */
export function OrderFeedback() {
  const act = useAct();
  const [mode, setMode] = useState<Mode>("all");
  const sig = mode === "low" ? "?low=1" : "";
  const first = useQuery((signal) => api.get<FeedbackPage>(`/order-feedback${sig}`, { signal }), [sig]);
  const [extra, setExtra] = useState<FeedbackRow[]>([]);
  const [next, setNext] = useState<number | null>(null);
  useEffect(() => {
    setExtra([]);
    setNext(first.data?.next ?? null);
  }, [first.data]);
  const more = async () => {
    if (!next) return;
    const page = await act.run(() => api.get<FeedbackPage>(`/order-feedback?${mode === "low" ? "low=1&" : ""}before=${next}`));
    if (!page) return;
    setExtra((cur) => mergeFeedback(cur, page.items));
    setNext(page.next);
  };
  const d = first.data;
  const rows = mergeFeedback(d?.items ?? [], extra);
  const max = d ? Math.max(...Object.values(d.summary.distribution)) : 0;

  const columns: Column<FeedbackRow>[] = [
    { key: "when", header: t("fbk.col.when"), cell: (r) => <time dateTime={r.createdAt}>{formatDateTime(r.createdAt)}</time> },
    { key: "company", header: t("fbk.col.company"), mobile: "title", cell: (r) => <><strong>{r.company}</strong><div class="fbk-muted">{t("fbk.by", { name: r.ratedBy })}</div></> },
    { key: "batch", header: t("fbk.col.batch"), cell: (r) => r.batchRef },
    { key: "stars", header: t("fbk.col.stars"), cell: (r) => <StarsView value={r.stars} size="sm" label={t("fbk.stars.label", { n: String(r.stars) })} /> },
    {
      key: "reasons",
      header: t("fbk.col.reasons"),
      cell: (r) => (
        <>
          {r.reasons.length ? <div class="fbk-reasons">{r.reasons.map((x) => <StatusPill key={x} tone="neutral">{t(`fbk.reason.${x}` as CopyKey)}</StatusPill>)}</div> : null}
          {r.comment ? <p class="fbk-comment">{r.comment}</p> : null}
        </>
      ),
    },
    {
      key: "followup",
      header: t("fbk.col.followup"),
      cell: (r) => (
        <div class="fbk-fu">
          <StatusPill tone={FOLLOWUP_TONE[r.followup]}>{t(`fbk.fu.${r.followup}` as CopyKey)}</StatusPill>
          {r.followup === "waiting" || r.followup === "overdue" || r.followup === "in_progress" ? (r.dueAt ? <span class="fbk-muted">{t("fbk.fu.due", { d: formatDate(r.dueAt) })}</span> : null) : null}
          {r.followup === "done" && r.resultNote ? <span class="fbk-muted">{t("fbk.fu.result", { r: r.resultNote })}</span> : null}
          {r.taskId && r.followup !== "none" ? <Button size="sm" variant="ghost" onClick={() => navigate("/staff/tasks")}>{t("fbk.tasks")}</Button> : null}
        </div>
      ),
    },
  ];

  return (
    <div class="ad-page">
      <h1 class="ad-title">{t("fbk.title")}</h1>
      <p class="st-login__sub">{t("fbk.sub")}</p>
      {first.error ? (
        <InlineAlert tone="warn" title={t("fbk.loadFail")}><Button size="sm" variant="secondary" onClick={() => void first.refetch()}>{t("fbk.retry")}</Button></InlineAlert>
      ) : null}
      {d ? (
        <>
          <div class="fbk-kpis">
            <div class="fbk-kpi">
              <span class="fbk-kpi__v">{d.summary.average === null ? t("fbk.kpi.none") : formatNumber(d.summary.average)}</span>
              {d.summary.average !== null ? <StarsView value={d.summary.average} label={t("fbk.stars.label", { n: String(d.summary.average) })} /> : null}
              <span class="fbk-kpi__l">{t("fbk.kpi.avg")}</span>
            </div>
            <div class="fbk-kpi"><span class="fbk-kpi__v">{formatNumber(d.summary.count)}</span><span class="fbk-kpi__l">{t("fbk.kpi.count")}</span></div>
            <div class="fbk-kpi"><span class="fbk-kpi__v">{formatNumber(d.summary.low)}</span><span class="fbk-kpi__l">{t("fbk.kpi.low")}</span></div>
            <div class="fbk-kpi">
              <span class="fbk-kpi__l">{t("fbk.dist")}</span>
              <div class="fbk-dist">
                {(["5", "4", "3", "2", "1"] as const).map((n) => (
                  <div key={n} class="fbk-dist__row">
                    <span>{t("fbk.dist.row", { n, c: formatNumber(d.summary.distribution[n]) })}</span>
                    <span class="fbk-dist__bar" aria-hidden="true"><span class={Number(n) <= d.lowStars ? "fbk-dist__fill is-low" : "fbk-dist__fill"} style={{ inlineSize: `${barPct(d.summary.distribution[n], max)}%` }} /></span>
                    <span />
                  </div>
                ))}
              </div>
            </div>
          </div>
          <div class="fbk-toolbar">
            <div class="fbk-seg" role="group" aria-label={t("fbk.title")}>
              <Button size="sm" variant={mode === "all" ? "primary" : "ghost"} aria-pressed={mode === "all"} onClick={() => setMode("all")}>{t("fbk.filter.all")}</Button>
              <Button size="sm" variant={mode === "low" ? "primary" : "ghost"} aria-pressed={mode === "low"} onClick={() => setMode("low")}>{t("fbk.filter.low")}</Button>
            </div>
            <span class="fbk-muted">{t("fbk.rule", { s: String(d.lowStars), h: String(d.replyHours) })}</span>
          </div>
        </>
      ) : null}
      <DataTable
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        caption={t("fbk.title")}
        loading={first.loading}
        empty={<EmptyState title={mode === "low" ? t("fbk.emptyLow") : t("fbk.empty")} />}
      />
      {next ? <div><Button variant="secondary" loading={act.busy} onClick={() => void more()}>{t("fbk.more")}</Button></div> : null}
    </div>
  );
}
