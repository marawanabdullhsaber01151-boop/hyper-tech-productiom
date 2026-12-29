/** أدوار صفحات الموظفين في ملف صغير، عشان الراوتر يفحص الصلاحية من غير ما يحمّل الصفحة نفسها. */
import { SALES_ROLES } from "../admin/session";

/** نفس أدوار قايمة /nav للمشتريات + رئيس المجلس. */
export const STOCK_ROLES = ["chairman", "purchasing_manager", "buyer", "warehouse_manager", "storekeeper"] as const;

/** لازم تتطابق مع ACCESS.systemHealthRead في السيرفر. */
export const HEALTH_ROLES = ["chairman", "executive_manager"] as const;

export const SALES_PAGE_ROLES = SALES_ROLES;

/** لازم تتطابق مع RETURN_VIEW_ROLES في السيرفر (src/lib/salesReturnCore.ts). */
/** لازم تتطابق مع RTV_VIEW_ROLES / RTV_REQUEST_ROLES في السيرفر (src/lib/supplierReturnCore.ts). */
export const SUPPLIER_RETURN_PAGE_ROLES = ["chairman", "executive_manager", "purchasing_manager", "buyer", "warehouse_manager", "storekeeper"] as const;
export const SUPPLIER_RETURN_REQUEST_ROLES = ["chairman", "executive_manager", "purchasing_manager", "buyer"] as const;

/** نفس RETURN_REQUEST_ROLES في السيرفر. */
export const SALES_RETURN_REQUEST_ROLES = ["chairman", "executive_manager", "sales_manager", "offline_seller", "online_seller"] as const;
export const SALES_RETURN_PAGE_ROLES = ["chairman", "executive_manager", "sales_manager", "offline_seller", "online_seller", "warehouse_manager", "storekeeper"] as const;

/** لازم تتطابق مع PERMISSIONS.finance في السيرفر. */
export const FINANCE_PAGE_ROLES = ["chairman", "executive_manager"] as const;

/** نفس PERMISSIONS.contacts.view / write في السيرفر. */
export const CONTACT_ROLES = ["chairman", "executive_manager", "sales_manager", "online_seller", "offline_seller", "hr", "hr_manager"] as const;
export const CONTACT_WRITE_ROLES = ["chairman", "sales_manager", "online_seller", "offline_seller", "hr", "hr_manager"] as const;

/** نفس OPERATIONS_CONTROL_ROLES.caseView / planEdit في السيرفر (مركز قيادة التشغيل). */
/** الإنتاج: اتحاد أدوار طلبات الإنتاج والجودة (التفاصيل في productionRules). */
export { PRODUCTION_PAGE_ROLES } from "./productionRules";

/** الهندسة: نفس engineeringRoles في السيرفر. */
import { ENGINEERING_ROLES } from "./engineeringCore";
import { RECIPE_VIEW_ROLES } from "./recipesCore";
/** البيانات الأساسية: نفس FOUNDATION_ROLES في السيرفر. */
import { FOUNDATION_ROLES } from "./foundationCore";
export const FOUNDATION_PAGE_ROLES: readonly string[] = FOUNDATION_ROLES;

/** التخطيط: نفس planningRoles في السيرفر. */
import { PLANNING_ROLES } from "./planningCore";
export const PLANNING_PAGE_ROLES: readonly string[] = PLANNING_ROLES;

export const ENGINEERING_PAGE_ROLES = [...new Set([...ENGINEERING_ROLES, ...RECIPE_VIEW_ROLES])] as readonly string[];

export const OPERATIONS_ROLES = ["chairman", "executive_manager", "operations_manager"] as const;

/** فحص استلام الخامات: نفس RECEIPT_READ_ROLES في السيرفر (src/lib/receiving.ts). */
export const RECEIVING_PAGE_ROLES = ["chairman", "executive_manager", "purchasing_manager", "buyer", "warehouse_manager", "storekeeper", "raw_material_quality_controller"] as const;

/** سجل النشاط: نفس ACTIVITY_ROLES في السيرفر (src/routes/activity.ts). */
export { ACTIVITY_ROLES as ACTIVITY_PAGE_ROLES } from "./activityCore";

/** صندوق الاعتمادات: نفس APPROVER_ROLES في السيرفر (src/lib/approvalsInbox.ts). */
export { APPROVER_ROLES as APPROVALS_PAGE_ROLES } from "./approvalsCore";

/** مركز الإعدادات: نفس صلاحية settings.manageUsers في السيرفر (رئيس المجلس). */
export { SETTINGS_ROLES as SETTINGS_PAGE_ROLES } from "./settingsCore";
export { REPORT_PAGE_ROLES } from "./reportsCore";

/** صفحة المخازن: نفس قايمة السيرفر (WAREHOUSE_VIEW_ROLES). السيرفر بيحدد النوع لكل دور. */
export const WAREHOUSE_PAGE_ROLES = ["chairman", "executive_manager", "warehouse_manager", "storekeeper", "operations_manager", "production_manager", "production_controller", "purchasing_manager", "buyer", "raw_material_quality_controller", "sales_manager", "online_seller", "offline_seller"] as const;
export const STOCK_MOVEMENT_PAGE_ROLES = ["chairman", "executive_manager", "warehouse_manager", "storekeeper"] as const;
/** شاشة إشعارات السلامة (59): نفس SAFETY_VIEW_ROLES وSAFETY_MANAGE_ROLES في السيرفر. */
export const SAFETY_PAGE_ROLES = ["chairman", "executive_manager", "operations_manager", "production_manager", "quality_engineer", "sales_manager"] as const;
export const SAFETY_MANAGE_PAGE_ROLES = ["chairman", "executive_manager", "operations_manager", "production_manager", "quality_engineer"] as const;

/** شاشة شكاوى وتقييمات العملاء (58): نفس FEEDBACK_VIEW_ROLES في السيرفر. */
export const FEEDBACK_PAGE_ROLES = ["chairman", "executive_manager", "sales_manager", "online_seller", "hr", "hr_manager"] as const;

/** «شغلي»: العامل بحسابه + المشرف (ADR 0088). نفس أدوار صفحة departments.ts. */
export { MY_WORK_ROLES as MY_WORK_PAGE_ROLES } from "./myWorkRoles";
export { CARTON_PACK_PAGE_ROLES, CARTON_RECEIVE_PAGE_ROLES } from "./cartonCore";
