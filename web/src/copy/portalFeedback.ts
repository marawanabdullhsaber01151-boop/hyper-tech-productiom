/** @format */
// تقييم الطلب بعد التسليم (خطوة 58): شاشة العميل في «طلباتي».
import { registerCopy } from "./registry";

export const portalFeedbackCopy = {
  "p.fb.title": "قيّم طلبك",
  "p.fb.intro": "الطلب اتسلّم. رأيك بيساعدنا نحسّن، وأي مشكلة بنتصل بيك فيها.",
  "p.fb.stars": "تقييمك للطلب",
  "p.fb.star.1": "نجمة واحدة (سيئ جدًا)",
  "p.fb.star.2": "نجمتين (سيئ)",
  "p.fb.star.3": "3 نجوم (مقبول)",
  "p.fb.star.4": "4 نجوم (جيد)",
  "p.fb.star.5": "5 نجوم (ممتاز)",
  "p.fb.reasons": "إيه اللي ماعجبكش؟ (اختياري)",
  "p.fb.reason.late": "تأخير في التسليم",
  "p.fb.reason.damaged": "بضاعة تالفة",
  "p.fb.reason.quantity": "كمية ناقصة أو غلط",
  "p.fb.reason.quality": "جودة المنتج",
  "p.fb.reason.packaging": "التغليف",
  "p.fb.reason.service": "التعامل والخدمة",
  "p.fb.comment": "تعليقك (اختياري)",
  "p.fb.commentPh": "اكتب لنا في سطرين لو حابب",
  "p.fb.send": "ابعت التقييم",
  "p.fb.pick": "اختار عدد النجوم الأول",
  "p.fb.thanks": "شكرًا على تقييمك.",
  "p.fb.thanksLow": "شكرًا، وآسفين على التجربة. مدير المبيعات هيتصل بيك خلال {h} ساعة.",
  "p.fb.done": "قيّمت الطلب ده {n} من 5",
  "p.fb.doneLabel": "{n} من 5",
  "p.fb.rate": "قيّم الطلب",
} as const;

registerCopy(portalFeedbackCopy);
