import "../../copy/portalFeedback";
import { useState } from "preact/hooks";
import { t, type CopyKey } from "../../copy";
import { Button, Card, InlineAlert, Textarea, useToast } from "../../design/components";
import { StarRating, StarsView } from "../../design/StarRating";
import { useMutation } from "../../api/hooks";
import { api } from "../api";
import type { OrderBatch } from "../types";

const REASONS = ["late", "damaged", "quantity", "quality", "packaging", "service"] as const;
/** نفس حد الإعدادات الافتراضي؛ السيرفر هو الحَكَم ورسالته بتظهر لو اختلف. الواجهة بس بتختار تعرض الأسباب لما التقييم ≤ 3. */
const SHOW_REASONS_AT = 3;

/** تقييم الطلب بعد التسليم: نجوم + أسباب (للمنخفض) + تعليق. بعد التقييم بيتحوّل لعرض للقراءة بس. */
export function OrderFeedback({ batch, onDone }: { batch: OrderBatch; onDone: () => void }) {
  const toast = useToast();
  const [stars, setStars] = useState(0);
  const [reasons, setReasons] = useState<string[]>([]);
  const [comment, setComment] = useState("");
  const send = useMutation(async () => {
    const r = await api.post<{ isLow: boolean; replyHours: number }>(`/portal/orders/${encodeURIComponent(batch.batchRef)}/feedback`, { stars, reasons, comment });
    toast({ tone: "success", message: r.isLow ? t("p.fb.thanksLow", { h: String(r.replyHours) }) : t("p.fb.thanks") });
    onDone();
  });
  if (batch.feedback) {
    return (
      <Card class="pt-fb">
        <div class="pt-fb__row">
          <StarsView value={batch.feedback.stars} label={t("p.fb.doneLabel", { n: String(batch.feedback.stars) })} />
          <span>{t("p.fb.done", { n: String(batch.feedback.stars) })}</span>
        </div>
        {batch.feedback.comment ? <p class="pt-muted">{batch.feedback.comment}</p> : null}
      </Card>
    );
  }
  if (!batch.canRate) return null;
  const toggle = (r: string) => setReasons((cur) => (cur.includes(r) ? cur.filter((x) => x !== r) : [...cur, r]));
  return (
    <Card class="pt-fb">
      <h3 class="pt-fb__title">{t("p.fb.title")}</h3>
      <p class="pt-muted">{t("p.fb.intro")}</p>
      <StarRating value={stars} onChange={setStars} label={t("p.fb.stars")} starLabel={(n) => t(`p.fb.star.${n}` as CopyKey)} disabled={send.loading} />
      {stars > 0 && stars <= SHOW_REASONS_AT ? (
        <fieldset class="pt-fb__reasons">
          <legend>{t("p.fb.reasons")}</legend>
          {REASONS.map((r) => (
            <label key={r} class="pt-fb__chip">
              <input type="checkbox" checked={reasons.includes(r)} onChange={() => toggle(r)} />
              <span>{t(`p.fb.reason.${r}` as CopyKey)}</span>
            </label>
          ))}
        </fieldset>
      ) : null}
      <label class="pt-fb__label">
        <span>{t("p.fb.comment")}</span>
        <Textarea value={comment} maxLength={1000} placeholder={t("p.fb.commentPh")} onInput={(e) => setComment((e.target as HTMLTextAreaElement).value)} />
      </label>
      {send.error ? <InlineAlert tone="danger">{send.error.message}</InlineAlert> : null}
      <Button loading={send.loading} disabled={stars === 0} onClick={() => void send.mutate(undefined)}>
        {stars === 0 ? t("p.fb.pick") : t("p.fb.send")}
      </Button>
    </Card>
  );
}
