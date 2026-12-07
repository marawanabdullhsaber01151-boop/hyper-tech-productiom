/**
 * كل نص ظاهر للمستخدم في الواجهة الجديدة بيتكتب هنا بس.
 * الأسلوب: عربي بسيط ومباشر، إداري عصري. (راجع docs/design/voice-and-tone.md)
 * القيمة: نص، أو كائن جموع { zero, one, two, few, many, other } بيستخدم {n}.
 */
import { portalCopy } from "./portal";
import { adminCopy } from "./admin";
import { chatCopy } from "./chat";
import { staffCopy } from "./staff";
import type { salesCopy } from "./sales";
import type { invCopy } from "./inv";
import type { purchasesCopy } from "./purchases";
import type { contactsCopy } from "./contacts";
import type { operationsCopy } from "./operations";
import type { engineeringCopy } from "./engineering";
import type { planningCopy } from "./planning";
import type { foundationCopy } from "./foundation";
import type { receivingCopy } from "./receiving";
import type { quotesCopy } from "./quotes";
import type { viewAsCopy } from "./viewas";
import type { ledgerCopy } from "./ledger";
import type { guideCopy } from "./guide";
import type { guide2Copy } from "./guide2";
import type { guide3Copy } from "./guide3";
import type { guide4Copy } from "./guide4";
import type { guide5Copy } from "./guide5";
import type { guide6Copy } from "./guide6";
import type { guide7Copy } from "./guide7";
import type { portalGuideCopy } from "./portalGuide";
import type { transfersCopy } from "./transfers";
import type { balancesCopy } from "./balances";
import type { periodsCopy } from "./periods";
import type { eInvoiceCopy } from "./eInvoice";
import type { warehousesCopy } from "./warehouses";
import type { costingCopy } from "./costing";
import type { salesReturnsCopy } from "./salesReturns";
import type { supplierReturnsCopy } from "./supplierReturns";
import type { movementsCopy } from "./movements";
import type { pageHelpCopy } from "./pageHelp";
import type { feedbackCopy } from "./feedback";
import type { safetyCopy } from "./safety";
import type { portalSafetyCopy } from "./portalSafety";
import type { portalFeedbackCopy } from "./portalFeedback";
import type { activityCopy } from "./activity";
import type { approvalsCopy } from "./approvals";
import type { approvalsAdminCopy } from "./approvalsAdmin";
import type { reportsCopy } from "./reports";
import type { settingsCopy } from "./settings";
import type { productionCopy } from "./production";
import { tasksCopy } from "./tasks";

export type Plural = { zero?: string; one?: string; two?: string; few?: string; many?: string; other: string };
export type Msg = string | Plural;

export const ar = {
  "common.terms.label": "الدفع: {terms}",
  "common.terms.cash": "نقدي",
  "common.terms.credit_15": "آجل 15 يوم",
  "common.terms.credit_30": "آجل 30 يوم",
  "common.terms.credit_60": "آجل 60 يوم",
  "common.qty.cartons": "{n} كرتونة (الكرتونة {per} قطعة)",
  "common.qty.cartonsLoose": "{n} كرتونة + {loose} قطعة (الكرتونة {per} قطعة)",
  "common.qty.total": "الإجمالي {pieces} قطعة",
  "common.qty.perCarton": "الكرتونة = {per} قطعة",
  "common.save": "احفظ",
  "common.saved": "تم الحفظ",
  "common.cancel": "إلغاء",
  "common.close": "قفل",
  "common.confirm": "تأكيد",
  "common.delete": "امسح",
  "common.edit": "تعديل",
  "common.back": "رجوع",
  "common.next": "التالي",
  "common.done": "تمام",
  "common.search": "ابحث",
  "common.loading": "ثواني...",
  "common.retry": "جرّب تاني",
  "common.copy": "انسخ",
  "common.copied": "تم النسخ",
  "common.copyFailed": "ماقدرناش ننسخ. حدّد النص وانسخه بإيدك.",
  "common.more": "المزيد",
  "common.required": "مطلوب",
  "common.optional": "اختياري",
  "common.showPassword": "اعرض الباسورد",
  "common.hidePassword": "اخفي الباسورد",
  "common.clearFilters": "امسح الفلاتر",
  "common.filters": "فلاتر",
  "common.actions": "إجراءات",
  "common.yes": "أيوه",
  "common.no": "لأ",

  "error.generic": "حصلت مشكلة. جرّب تاني بعد شوية.",
  "error.network": "الاتصال ضعيف أو واقف. تأكد من النت وجرّب تاني.",
  "error.server": "السيرفر مش بيرد دلوقتي. جرّب تاني بعد شوية.",
  "error.forbidden": "مالكش صلاحية للحاجة دي.",
  "error.notFound": "مش لاقيين اللي بتدوّر عليه.",
  "error.session": "الجلسة خلصت. سجّل دخول تاني.",
  "error.boundary.title": "الصفحة وقفت",
  "error.boundary.body": "حصل خطأ غير متوقع. اللي كتبته متحفوظ، حدّث الصفحة وكمّل.",
  "error.boundary.reload": "حدّث الصفحة",

  "field.invalid": "في بيانات محتاجة مراجعة.",
  "phone.label": "رقم الموبايل",
  "phone.hint": "رقم مصري، زي 01012345678",
  "phone.invalid": "الرقم ده مش مظبوط. اكتب 11 رقم يبدأ بـ 010 أو 011 أو 012 أو 015.",

  "table.empty": "مفيش بيانات",
  "table.rowsOf": "{from}–{to} من {total}",
  "table.page": "صفحة {n}",
  "table.prev": "السابق",
  "table.next": "التالي",
  "table.sort": "رتّب حسب {name}",
  "table.selected": {
    zero: "ماحددتش حاجة",
    one: "حددت عنصر",
    two: "حددت عنصرين",
    few: "حددت {n} عناصر",
    many: "حددت {n} عنصر",
    other: "حددت {n} عنصر",
  },

  "dialog.close": "اقفل النافذة",
  "drawer.close": "اقفل القائمة",
  "toast.dismiss": "شيل الإشعار",
  "tabs.label": "تبويبات",
  "steps.progress": "الخطوة {n} من {total}",
  "steps.back": "الخطوة اللي فاتت",
  "steps.next": "الخطوة الجاية",
  "steps.finish": "خلّصنا",

  "code.label": "الكود",
  "code.char": "الخانة {n} من {total}",
  "code.paste": "تقدر تلزق الكود كله مرة واحدة.",
  "company.codeLabel": "كود الشركة",
  "company.codeInvalid": "الكود ده مش مظبوط. راجع الحروف والأرقام.",
  "company.codeCopy": "انسخ الكود",
  "share.link": "الرابط",
  "share.copyLink": "انسخ الرابط",
  "share.showQr": "اعرض QR",
  "share.hideQr": "اخفي QR",
  "share.qrAlt": "QR للرابط",
  "share.whatsapp": "ابعت على واتساب",

  "status.pending": "مستني",
  "status.active": "شغّال",
  "status.done": "خلص",
  "status.canceled": "ملغي",
  "status.blocked": "واقف",
  "status.draft": "مسودة",

  "perm.matrix.label": "مصفوفة الصلاحيات",
  "perm.matrix.all": "الكل",
  "perm.matrix.none": "ولا حاجة",
  "perm.matrix.locked": "الصلاحية دي مقفولة عليك.",

  "empty.title": "مفيش حاجة هنا لسه",
  "empty.search": "مفيش نتايج للبحث ده",
  "empty.searchHint": "جرّب كلمة تانية أو امسح الفلاتر.",

  "theme.mode.light": "فاتح",
  "theme.mode.dark": "غامق",
  "theme.mode.system": "زي الجهاز",

  "pager.label": "التنقل بين الصفحات",
  "toast.region": "إشعارات",
  "money.egp": "ج.م",
  "time.now": "دلوقتي",
  "accent.blue": "أزرق",
  "accent.teal": "تركواز",
  "accent.green": "أخضر",
  "accent.orange": "برتقالي",
  "accent.rose": "وردي",
  "accent.violet": "بنفسجي",
  "accent.slate": "رمادي",

  "a11y.skip": "روح للمحتوى",
  "a11y.required": "(مطلوب)",
  ...portalCopy,
  ...adminCopy,
  ...staffCopy,
  ...tasksCopy,
  ...chatCopy,
} as const satisfies Record<string, Msg>;

/** مفاتيح الحزمة الرئيسية + نصوص الصفحات المتحمّلة بالكسل (registry.ts). النوع بس، من غير ما الملفات دي تدخل الحزمة. */
export type LazyCopy = typeof salesCopy & typeof purchasesCopy & typeof contactsCopy & typeof operationsCopy & typeof productionCopy & typeof engineeringCopy & typeof invCopy & typeof planningCopy & typeof foundationCopy & typeof receivingCopy & typeof activityCopy & typeof approvalsCopy & typeof approvalsAdminCopy & typeof settingsCopy & typeof reportsCopy & typeof quotesCopy & typeof viewAsCopy & typeof ledgerCopy & typeof guideCopy & typeof guide2Copy & typeof guide3Copy & typeof guide4Copy & typeof guide5Copy & typeof guide6Copy & typeof guide7Copy & typeof portalGuideCopy & typeof transfersCopy & typeof balancesCopy & typeof periodsCopy & typeof eInvoiceCopy & typeof warehousesCopy & typeof costingCopy & typeof salesReturnsCopy & typeof supplierReturnsCopy & typeof movementsCopy & typeof pageHelpCopy & typeof feedbackCopy & typeof safetyCopy & typeof portalSafetyCopy & typeof portalFeedbackCopy;
export type CopyKey = keyof typeof ar | keyof LazyCopy;
