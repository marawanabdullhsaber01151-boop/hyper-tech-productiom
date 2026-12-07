/** @format */
// إشعارات السلامة وتتبّع الدفعة (خطوة 59): نصوص شاشة العميل وتنبيه الرئيسية.
import { registerCopy } from "./registry";

export const portalSafetyCopy = {
  "p.saf.title": "إشعارات السلامة",
  "p.saf.empty": "مفيش إشعارات سلامة. هتلاقي هنا أي إشعار من المصنع بخصوص منتجاتك.",
  "p.saf.lot": "التشغيلة: {lot}",
  "p.saf.orders": "طلباتك المتأثرة: {orders}",
  "p.saf.action": "المطلوب منك: {a}",
  "p.saf.ack": "أقرّ بالاستلام",
  "p.saf.acked": "تم الإقرار {when}",
  "p.saf.ackedBy": "تم الإقرار {when} بواسطة {who}",
  "p.saf.due": "أقرّ قبل {when}",
  "p.saf.overdue": "عدّى موعد الإقرار",
  "p.saf.done": "تم تسجيل إقرارك. شكرًا.",
  "p.saf.banner": "عندك {n} إشعار سلامة محتاج إقرارك.",
  "p.saf.open": "افتح الإشعارات",
  "p.saf.kind.recall": "استدعاء منتج",
  "p.saf.kind.safety": "تنبيه سلامة",
  "p.saf.kind.info": "إشعار معلومات",
} as const;

registerCopy(portalSafetyCopy);
