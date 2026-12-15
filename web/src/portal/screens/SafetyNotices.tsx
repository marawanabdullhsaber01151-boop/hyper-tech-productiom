import "../../copy/portalSafety";
import { t, type CopyKey } from "../../copy";
import { Button, Card, EmptyState, InlineAlert, StatusPill, useToast } from "../../design/components";
import { useMutation, useQuery } from "../../api/hooks";
import { formatDateTime } from "../../lib/format";
import { api } from "../api";
import { joinList, type PortalNotice } from "../safetyCore";
import { ListSkeleton, LoadError } from "./shared";

const TONE = { recall: "danger", safety: "warn", info: "info" } as const;

/** إشعارات السلامة من المصنع: التشغيلة والطلبات المتأثرة والمطلوب، وزرار إقرار بالاستلام (مرة واحدة). */
export function SafetyNotices() {
  const toast = useToast();
  const q = useQuery((signal) => api.get<{ items: PortalNotice[] }>("/portal/safety-notices", { signal }), []);
  const ack = useMutation(async (id: number) => {
    await api.post<unknown>(`/portal/safety-notices/${id}/ack`, {});
    toast({ tone: "success", message: t("p.saf.done") });
    await q.refetch();
  });
  const items = q.data?.items ?? [];
  return (
    <>
      <div class="pt-page-head"><h1 class="pt-page-title">{t("p.saf.title")}</h1></div>
      {q.error ? <LoadError error={q.error} onRetry={() => void q.refetch()} /> : null}
      {q.loading && !q.data ? <ListSkeleton /> : null}
      {q.data && items.length === 0 ? <EmptyState title={t("p.saf.empty")} /> : null}
      {ack.error ? <InlineAlert tone="danger">{ack.error.message}</InlineAlert> : null}
      {items.map((n) => (
        <Card key={n.id} class="pt-saf" as="section">
          <div class="pt-saf__head">
            <StatusPill tone={TONE[n.kind]}>{t(`p.saf.kind.${n.kind}` as CopyKey)}</StatusPill>
            <h2 class="pt-saf__title">{n.title}</h2>
          </div>
          <p class="pt-saf__body">{n.body}</p>
          <p class="pt-muted">{t("p.saf.lot", { lot: n.lot })}</p>
          <p class="pt-muted">{t("p.saf.orders", { orders: joinList(n.orderNumbers) })}</p>
          {n.actionRequired ? <p class="pt-saf__action">{t("p.saf.action", { a: n.actionRequired })}</p> : null}
          {n.state === "acknowledged" && n.ackedAt ? (
            <p class="pt-muted">{n.ackedBy ? t("p.saf.ackedBy", { when: formatDateTime(n.ackedAt), who: n.ackedBy }) : t("p.saf.acked", { when: formatDateTime(n.ackedAt) })}</p>
          ) : (
            <div class="pt-saf__foot">
              <span class={n.state === "overdue" ? "pt-saf__due is-late" : "pt-saf__due"}>{n.state === "overdue" ? t("p.saf.overdue") : t("p.saf.due", { when: formatDateTime(n.ackDueAt) })}</span>
              <Button loading={ack.loading} onClick={() => void ack.mutate(n.id)}>{t("p.saf.ack")}</Button>
            </div>
          )}
        </Card>
      ))}
    </>
  );
}
