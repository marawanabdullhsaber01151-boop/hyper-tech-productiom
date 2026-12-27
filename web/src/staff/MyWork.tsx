import "../copy/production";
import { useState } from "preact/hooks";
import { useAct } from "../admin/act";
import { api } from "../admin/api";
import { useQuery } from "../api/hooks";
import { t, type CopyKey } from "../copy";
import { Button, EmptyState, InlineAlert, Spinner, StatusPill } from "../design/components";
import { formatDateTime, formatNumber } from "../lib/format";
import { FinishDialog, StartDialog, StopDialog } from "./JobCards";
import { HandoverDialog } from "./Handover";
import { CARD_TONE, canHandover, cardActions, splitMyCards, type JobCard } from "./jobCardsCore";
import { JOB_CARD_SCRAP_REASONS_URL } from "./ScrapReasons";
import "./Production.css";

type Dlg = null | { kind: "start" | "finish" | "stop" | "handover"; card: JobCard };

/** صفحة العامل المبسّطة (موبايل أولًا): كروته بس، أزرار كبيرة، من غير جداول. */
export function MyWork() {
  const q = useQuery((signal) => api.get<JobCard[]>("/job-cards?mine=1", { signal }), []);
  const me = useQuery((signal) => api.get<{ workerLinked: boolean }>("/job-cards/me", { signal }).catch(() => ({ workerLinked: true })), []);
  const [dlg, setDlg] = useState<Dlg>(null);
  const act = useAct();
  const cards = splitMyCards(Array.isArray(q.data) ? q.data : []);
  const done = async () => { setDlg(null); await q.refetch(); };
  const resume = async (c: JobCard) => {
    const ok = await act.run(async () => { await api.post<unknown>(`/job-cards/${c.id}/stoppage/end`, {}); return true; }, t("prd.jc.resumed"));
    if (ok) await q.refetch();
  };
  const total = cards.active.length + cards.next.length + cards.handover.length + cards.recent.length;

  const card = (c: JobCard) => {
    const a = cardActions(c.status, false, c.openStoppageId);
    return (
      <article key={c.id} class="prd-my-card" data-status={c.status}>
        <header class="prd-my-card__head">
          <strong>{c.cardNumber}</strong>
          <StatusPill tone={CARD_TONE[c.status]}>{c.openStoppageId ? t("prd.jc.stoppedNow") : t(`prd.jc.s.${c.status}` as CopyKey)}</StatusPill>
        </header>
        <dl class="prd-my-card__kv">
          <div><dt>{t("prd.my.card.op")}</dt><dd>{c.operationNo} · {c.operationName}</dd></div>
          <div><dt>{t("prd.my.card.machine")}</dt><dd>{c.machineCode} {c.machineName}</dd></div>
          <div><dt>{t("prd.my.card.qty")}</dt><dd>{formatNumber(Number(c.plannedQty))}</dd></div>
          <div><dt>{t("prd.my.card.order")}</dt><dd>{c.orderNumber}</dd></div>
          {c.startedAt && c.status === "running" ? <div><dt>{t("prd.my.card.since")}</dt><dd>{formatDateTime(c.startedAt)}</dd></div> : null}
        </dl>
        {c.status === "done" ? <p class="prd-muted">{t("prd.my.card.result", { good: formatNumber(Number(c.goodQty)), scrap: formatNumber(Number(c.scrapQty)), rework: formatNumber(Number(c.reworkQty)) })}</p> : null}
        <div class="prd-my-card__actions">
          {a.start ? <Button onClick={() => setDlg({ kind: "start", card: c })}>{t("prd.jc.start")}</Button> : null}
          {a.stop ? <Button variant="secondary" onClick={() => setDlg({ kind: "stop", card: c })}>{t("prd.jc.stop")}</Button> : null}
          {a.resume ? <Button onClick={() => void resume(c)}>{t("prd.jc.resume")}</Button> : null}
          {a.finish ? <Button onClick={() => setDlg({ kind: "finish", card: c })}>{t("prd.jc.finish")}</Button> : null}
          {canHandover(c) ? <Button onClick={() => setDlg({ kind: "handover", card: c })}>{t("prd.jc.handover")}</Button> : null}
        </div>
      </article>
    );
  };
  const section = (title: CopyKey, list: JobCard[]) => (list.length ? <section class="prd-my-sec"><h2 class="prd-my-sec__title">{t(title)}</h2>{list.map(card)}</section> : null);

  return (
    <div class="ad-page prd-my">
      <h1 class="ad-title">{t("prd.my.title")}</h1>
      <p class="prd-muted">{t("prd.my.sub")}</p>
      <div class="prd-toolbar"><Button variant="secondary" size="sm" loading={q.loading} onClick={() => void q.refetch()}>{t("prd.my.refresh")}</Button></div>
      {q.error ? <InlineAlert tone="danger" title={t("prd.err")}>{q.error.message}</InlineAlert> : null}
      {q.loading && !q.data ? <Spinner /> : null}
      {me.data && !me.data.workerLinked ? <InlineAlert tone="warn">{t("prd.my.noWorker")}</InlineAlert> : null}
      {!q.loading && total === 0 && (!me.data || me.data.workerLinked) ? <EmptyState title={t("prd.my.empty")} compact /> : null}
      {section("prd.my.active", cards.active)}
      {section("prd.my.next", cards.next)}
      {section("prd.my.handover", cards.handover)}
      {section("prd.my.recent", cards.recent)}
      {dlg?.kind === "start" ? <StartDialog card={dlg.card} onClose={() => setDlg(null)} onDone={done} /> : null}
      {dlg?.kind === "finish" ? <FinishDialog card={dlg.card} reasonsUrl={JOB_CARD_SCRAP_REASONS_URL} onClose={() => setDlg(null)} onDone={done} /> : null}
      {dlg?.kind === "handover" ? <HandoverDialog card={dlg.card} canVoid={false} onClose={() => setDlg(null)} onDone={done} /> : null}
      {dlg?.kind === "stop" ? <StopDialog card={dlg.card} onClose={() => setDlg(null)} onDone={done} /> : null}
    </div>
  );
}
