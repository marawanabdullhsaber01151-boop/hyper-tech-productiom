/** @format */
// مركز الإعدادات (الخطوة 40أ): سجل منظّم لكل إعداد (نوعه، حدوده، قيمته الافتراضية) + تحقق + حساب التغييرات. نقي من غير قاعدة بيانات.

export type SettingGroup = "company" | "operations" | "security";
export type SettingType = "text" | "email" | "int" | "select";
export interface SettingOption { value: string; label: string }
export interface SettingDef {
  key: string;
  group: SettingGroup;
  type: SettingType;
  label: string;
  hint?: string;
  unit?: string;
  default: string;
  min?: number;
  max?: number;
  maxLength?: number;
  options?: readonly SettingOption[];
}

const WEEKDAYS: readonly SettingOption[] = [
  { value: "6", label: "السبت" }, { value: "0", label: "الأحد" }, { value: "1", label: "الاثنين" }, { value: "2", label: "الثلاثاء" },
  { value: "3", label: "الأربعاء" }, { value: "4", label: "الخميس" }, { value: "5", label: "الجمعة" },
];

export const SETTING_DEFS: readonly SettingDef[] = [
  { key: "company_name", group: "company", type: "text", label: "اسم الشركة", default: "", maxLength: 120 },
  { key: "company_phone", group: "company", type: "text", label: "تليفون الشركة", default: "", maxLength: 40 },
  { key: "company_email", group: "company", type: "email", label: "إيميل الشركة", default: "", maxLength: 120 },
  { key: "company_address", group: "company", type: "text", label: "عنوان الشركة", default: "", maxLength: 250 },
  { key: "currency", group: "company", type: "select", label: "العملة", default: "EGP", options: [{ value: "EGP", label: "جنيه مصري" }, { value: "USD", label: "دولار أمريكي" }, { value: "SAR", label: "ريال سعودي" }] },
  { key: "fiscal_year_start", group: "company", type: "select", label: "بداية السنة المالية", default: "01-01", options: [{ value: "01-01", label: "يناير" }, { value: "04-01", label: "أبريل" }, { value: "07-01", label: "يوليو" }, { value: "10-01", label: "أكتوبر" }] },
  { key: "period.close_day", group: "company", type: "int", label: "يوم إقفال الشهر", hint: "اليوم من الشهر اللي بعده اللي لازم الفترة المحاسبية تتقفل فيه (من 1 لـ 28). في اليوم ده بتتعمل مهمة تذكير للإدارة العليا.", unit: "يوم", default: "5", min: 1, max: 28 },
  { key: "tax.vat_enabled", group: "company", type: "select", label: "ضريبة القيمة المضافة", hint: "مقفولة افتراضيًا: الأسعار والفواتير زي ما هي من غير أي ضريبة. التفعيل بيسجّل الإعداد بس دلوقتي، وتطبيقه على الفواتير بيتم في خطوة الفاتورة الإلكترونية بعد ما نتفق إن الأسعار شاملة الضريبة ولا لا.", default: "off", options: [{ value: "off", label: "مقفولة" }, { value: "on", label: "مفعّلة" }] },
  { key: "tax.vat_rate", group: "company", type: "int", label: "نسبة ضريبة القيمة المضافة", hint: "بتتستخدم لما الضريبة تكون مفعّلة. النسبة العادية في مصر 14.", unit: "%", default: "14", min: 0, max: 100 },
  { key: "credit.policy", group: "operations", type: "select", label: "سياسة حد الائتمان", hint: "لما أمر جديد يخلّي مديونية العميل تعدّي حده: «تحذير» = الأمر يعدّي والتجاوز يتسجّل ويتبيّن، «منع» = الأمر بيستنى اعتماد المدير التنفيذي أو رئيس المجلس، «مقفولة» = من غير فحص. العميل من غير حد مش بيتأثر.", default: "warn", options: [{ value: "warn", label: "تحذير" }, { value: "block", label: "منع لحد الاعتماد" }, { value: "off", label: "مقفولة" }] },
  { key: "production.delivery_tolerance_pct", group: "operations", type: "int", label: "سماح فرق الكمية عند استلام المخزن", hint: "لما الأمين يدخل الكمية الفعلية المستلمة، لو الفرق عن كمية الأمر (أو عن المقبول من الدفعات) أكبر من النسبة دي لازم يكتب السبب. صفر = أي فرق يحتاج سبب.", unit: "%", default: "5", min: 0, max: 50 },
  { key: "purchasing.variable_unit_tolerance_pct", group: "operations", type: "int", label: "سماح فرق الكمية الفعلية لوحدة الشراء المتغيرة", hint: "لما الفاحص يكتب الكمية الفعلية بوحدة المخزون (مثلًا طول بكرة أو وزن شيكارة) والفرق عن المعامل الاسمي أكبر من النسبة دي لازم يكتب السبب. صفر = أي فرق يحتاج سبب.", unit: "%", default: "10", min: 0, max: 50 },
  { key: "production.material_variance_tolerance_pct", group: "operations", type: "int", label: "سماح فرق الخامات المصروفة عن الوصفة", hint: "مقارنة الخامة المصروفة فعليًا (بعد المرتجع للمخزن) بالكمية المجمّدة على أمر الإنتاج. لو الصرف زاد عن الكمية بنسبة أكبر من دي الخامة بتتعلّم «زيادة». صفر = أي زيادة تتعلّم.", unit: "%", default: "5", min: 0, max: 50 },
  { key: "production.carton_overpack_tolerance_pct", group: "operations", type: "int", label: "سماح تعبئة كراتين أكتر من كمية الأمر", hint: "لو التعبئة (مجموع قطع الكراتين غير الملغية) عدّت كمية الأمر بنسبة أكبر من دي السيستم يرفض الكرتونة الجديدة. صفر = ممنوع تعبّي أكتر من الأمر.", unit: "%", default: "10", min: 0, max: 100 },
  { key: "work.start_hour", group: "operations", type: "int", label: "بداية الدوام", hint: "الساعة (بتوقيت القاهرة، من 0 لـ 23).", unit: "ساعة", default: "9", min: 0, max: 23 },
  { key: "work.end_hour", group: "operations", type: "int", label: "نهاية الدوام", hint: "الساعة (بتوقيت القاهرة، من 1 لـ 24) وبتكون بعد البداية.", unit: "ساعة", default: "17", min: 1, max: 24 },
  { key: "work.off_day", group: "operations", type: "select", label: "يوم الإجازة الأسبوعية", default: "5", options: WEEKDAYS },
  { key: "work.off_day_2", group: "operations", type: "select", label: "إجازة أسبوعية تانية", hint: "لو المصنع بيجازي يومين في الأسبوع. «من غير» = يوم واحد بس. بتأثر على السعة وتواريخ الانتهاء المتوقعة.", default: "none", options: [{ value: "none", label: "من غير" }, ...WEEKDAYS] },
  { key: "capacity.cap_percent", group: "operations", type: "int", label: "سقف تحميل المصنع", hint: "أقصى نسبة من وقت المركز بنحمّلها بالشغل (الباقي للأعطال والتغيير والطوارئ). الأعلى = سعة أكتر على الورق وخطر تأخير أكبر.", unit: "%", default: "85", min: 50, max: 100 },
  { key: "promise.confidence_percent", group: "operations", type: "int", label: "نسبة الثقة في وعد التسليم", hint: "الوعد بيتحسب من محاكاة: 80 يعني التاريخ اللي فيه 80% احتمال نخلص قبله أو فيه. الأعلى = وعد أبعد وأأمن.", unit: "%", default: "80", min: 50, max: 99 },
  { key: "promise.variability_percent", group: "operations", type: "int", label: "تذبذب مدة التصنيع في المحاكاة", hint: "قد إيه مدة الأمر ممكن تزيد أو تنقص عن المقدّر. 20 = من 10% أقل لـ30% أكتر. 0 = من غير محاكاة (حساب ثابت).", unit: "%", default: "20", min: 0, max: 100 },
  { key: "stock.adjust_threshold", group: "operations", type: "int", label: "حد اعتماد تسوية الجرد", hint: "قيمة الفرق الإجمالية (بالجنيه) في جرد المخزن. لو الفرق أقل من الحد أو يساويه، مدير المخازن يعتمد التسوية. لو أكتر، بتستنى اعتماد المدير التنفيذي أو رئيس المجلس. فرق على صنف تكلفته لسه مش معروفة بيروح للإدارة العليا دايمًا.", unit: "جنيه", default: "5000", min: 0, max: 100000000 },
  { key: "feedback.low_stars", group: "operations", type: "int", label: "حد التقييم المنخفض", hint: "تقييم العميل للطلب بعد التسليم. لو النجوم أقل من الرقم ده أو تساويه بتتفتح مهمة اتصال لمدير المبيعات. من 1 لـ 4.", unit: "نجوم", default: "3", min: 1, max: 4 },
  { key: "safety.ack_hours", group: "operations", type: "int", label: "مهلة إقرار العميل بإشعار السلامة", hint: "عدد الساعات (متصلة) اللي العميل لازم يقرّ فيها بالاستلام من البوابة بعد إشعار سلامة أو استدعاء. بعدها مهمة المتابعة بتتصعّد للمدير التنفيذي. تتحدد وقت إنشاء الإشعار.", unit: "ساعة", default: "24", min: 1, max: 168 },
  { key: "feedback.reply_hours", group: "operations", type: "int", label: "مهلة الاتصال بعد تقييم منخفض", hint: "عدد الساعات (متصلة) اللي مدير المبيعات لازم يتصل فيها بالعميل. بعدها المهمة بتتصعّد للمدير التنفيذي.", unit: "ساعة", default: "24", min: 1, max: 168 },
  { key: "quotes.validity_days", group: "operations", type: "int", label: "مدة صلاحية عرض السعر", hint: "عدد الأيام اللي العرض بيفضل شغال فيها من تاريخ إنشائه (تقدر تغيّرها في كل عرض). بعدها العميل ما يقدرش يطلب بالسعر ده.", unit: "يوم", default: "14", min: 1, max: 180 },
  { key: "quotes.approval_limit", group: "operations", type: "int", label: "حد إرسال العرض بدون مدير", hint: "عرض إجماليه أكبر من الرقم ده لازم رئيس المجلس أو المدير التنفيذي أو مدير المبيعات هو اللي يبعته. صفر = مفيش حد.", unit: "جنيه", default: "0", min: 0, max: 100000000 },
  { key: "approval.sla_hours", group: "operations", type: "int", label: "مهلة الرد على طلب الاعتماد", hint: "بساعات العمل. بعدها بيتفتح تنبيه للإدارة العليا.", unit: "ساعة عمل", default: "4", min: 1, max: 48 },
  { key: "stall.percent", group: "operations", type: "int", label: "حساسية «أمر واقف»", hint: "100 = الحدود الأصلية لكل مرحلة. أقل = تنبيه أبكر، وأكتر = تنبيه أبطأ.", unit: "%", default: "100", min: 25, max: 300 },
  { key: "security.require_2fa_top", group: "security", type: "select", label: "طلب التحقق بخطوتين للإدارة العليا", hint: "مقفول = صحة النظام ما بتذكرش الموضوع خالص. مفعّل = لو حساب رئيس مجلس الإدارة أو المدير التنفيذي من غير تحقق بخطوتين بتظهر ملاحظة.", default: "off", options: [{ value: "off", label: "مقفول" }, { value: "on", label: "مفعّل" }] },
];

/** مفاتيح قديمة مسموحة في السيرفر للتوافق، من غير شاشة (مفيش كود بيقراها). */
export const LEGACY_SETTING_KEYS: readonly string[] = ["company_logo", "currency_symbol", "language", "timezone", "low_stock_alert_enabled", "default_payment_terms", "invoice_footer_note", "vat_rate", "vat_enabled"];

/** سياسة الائتمان (52): قيمة تالفة أو غير موجودة ترجع «تحذير». */
export function deliveryTolerancePct(stored: Readonly<Record<string, string>>): number {
  const n = Number(resolveSettings(stored)["production.delivery_tolerance_pct"]);
  return Number.isFinite(n) ? n : 5;
}

export function materialVarianceTolerancePct(stored: Readonly<Record<string, string>>): number {
  const n = Number(resolveSettings(stored)["production.material_variance_tolerance_pct"]);
  return Number.isFinite(n) ? n : 5;
}

export function cartonOverpackTolerancePct(stored: Readonly<Record<string, string>>): number {
  const n = Number(resolveSettings(stored)["production.carton_overpack_tolerance_pct"]);
  return Number.isFinite(n) ? n : 10;
}

export function variableUnitTolerancePct(stored: Readonly<Record<string, string>>): number {
  const n = Number(resolveSettings(stored)["purchasing.variable_unit_tolerance_pct"]);
  return Number.isFinite(n) ? n : 10;
}

export function creditPolicySetting(stored: Readonly<Record<string, string>>): "off" | "warn" | "block" {
  const v = resolveSettings(stored)["credit.policy"];
  return v === "off" || v === "block" ? v : "warn";
}

/** إعداد الضريبة (50): مقفولة افتراضيًا. نسبة تالفة أو غير موجودة ترجع 14. */
export function taxConfig(stored: Readonly<Record<string, string>>): { enabled: boolean; ratePercent: number } {
  const values = resolveSettings(stored);
  return { enabled: values["tax.vat_enabled"] === "on", ratePercent: Number(values["tax.vat_rate"]) };
}

export const defOf = (key: string): SettingDef | undefined => SETTING_DEFS.find((d) => d.key === key);
export const isKnownKey = (key: string) => !!defOf(key) || LEGACY_SETTING_KEYS.includes(key);

export type ValueCheck = { ok: true; value: string } | { ok: false; error: "type" | "range" | "length" | "option" | "email" | "required" };

/** بيتحقق من قيمة إعداد ويرجّع الشكل المخزّن. السنة المالية القديمة («01») بتتحوّل لـ«01-01». */
export function checkValue(def: SettingDef, raw: unknown): ValueCheck {
  const s = typeof raw === "string" ? raw.trim() : typeof raw === "number" ? String(raw) : null;
  if (s === null) return { ok: false, error: "type" };
  if (def.type === "int") {
    if (!/^\d{1,4}$/.test(s)) return { ok: false, error: "type" };
    const n = Number(s);
    if (n < (def.min ?? 0) || n > (def.max ?? 9999)) return { ok: false, error: "range" };
    return { ok: true, value: String(n) };
  }
  if (def.type === "select") {
    const v = def.key === "fiscal_year_start" && /^\d{2}$/.test(s) ? `${s}-01` : s;
    return def.options?.some((o) => o.value === v) ? { ok: true, value: v } : { ok: false, error: "option" };
  }
  if (s.length > (def.maxLength ?? 250)) return { ok: false, error: "length" };
  if (def.type === "email" && s !== "" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) return { ok: false, error: "email" };
  if (def.key === "company_name" && s === "") return { ok: false, error: "required" };
  return { ok: true, value: s };
}

export type SettingValues = Record<string, string>;

/** القيم الفعلية: المخزّن لو صالح، وإلا الافتراضي (قيمة تالفة ما توقفش النظام). */
export function resolveSettings(stored: Readonly<Record<string, string>>): SettingValues {
  const out: SettingValues = {};
  for (const d of SETTING_DEFS) {
    const raw = stored[d.key];
    const c = raw === undefined ? null : checkValue(d, raw);
    out[d.key] = c && c.ok ? c.value : d.default;
  }
  return out;
}

export interface SettingChange { key: string; before: string; after: string }
export type SettingsIssue = { key: string; error: Exclude<ValueCheck, { ok: true }>["error"] | "unknown" | "hours" | "days" };

/** بيحسب اللي اتغير فعلًا (القيم المتساوية بتتجاهل) ويرجّع مشاكل التحقق، بما فيها: النهاية بعد البداية. */
export function planChanges(current: Readonly<Record<string, string>>, updates: Readonly<Record<string, unknown>>): { changes: SettingChange[]; issues: SettingsIssue[]; next: SettingValues } {
  const base = resolveSettings(current);
  const next: SettingValues = { ...base };
  const changes: SettingChange[] = [];
  const issues: SettingsIssue[] = [];
  for (const [key, raw] of Object.entries(updates)) {
    const def = defOf(key);
    if (!def) { issues.push({ key, error: "unknown" }); continue; }
    const c = checkValue(def, raw);
    if (!c.ok) { issues.push({ key, error: c.error }); continue; }
    next[key] = c.value;
    if (c.value !== base[key]) changes.push({ key, before: base[key], after: c.value });
  }
  if (Number(next["work.end_hour"]) <= Number(next["work.start_hour"])) issues.push({ key: "work.end_hour", error: "hours" });
  if (next["work.off_day_2"] !== "none" && next["work.off_day_2"] === next["work.off_day"]) issues.push({ key: "work.off_day_2", error: "days" });
  return { changes, issues, next };
}

export interface WorkConfig { startHour: number; endHour: number; offDay: number }
export interface OperationalConfig { work: WorkConfig; slaMinutes: number; stallFactor: number }

export function operationalConfig(values: Readonly<Record<string, string>>): OperationalConfig {
  const v = resolveSettings(values);
  return {
    work: { startHour: Number(v["work.start_hour"]), endHour: Number(v["work.end_hour"]), offDay: Number(v["work.off_day"]) },
    slaMinutes: Number(v["approval.sla_hours"]) * 60,
    stallFactor: Number(v["stall.percent"]) / 100,
  };
}
export const DEFAULT_OPERATIONAL: OperationalConfig = operationalConfig({});
