/**
 * ✅ تكوين الأقسام المركزي — المصدر الوحيد للحقيقة للتنقل الهرمي بالكامل.
 *
 * البنية 3 مستويات:
 *   القسم (Department) → المحور الوظيفي (Sub-function) → الصفحة (Page)
 *
 * هذا الملف يُستخدم من مكان واحد بس (`GET /api/v1/nav`) عشان يبني شجرة
 * التنقل الديناميكية للفرونت إند حسب دور المستخدم — بدل القائمة الثابتة
 * القديمة اللي كانت بتعرض كل الصفحات لكل الناس.
 *
 * ⚠️ قاعدة مهمة: صلاحيات الوصول هنا (roles) هي للعرض/التنقل فقط
 * (أي قسم/محور/صفحة يظهر لمين في الواجهة). الحماية الحقيقية تبقى دايمًا
 * في الباك إند عبر PERMISSIONS / requireRole / requirePermission على كل
 * route لوحده — هذا الملف لا يغيّر ولا يستبدل تلك الحماية بأي شكل.
 *
 * @format
 */

import type { UserRole } from "./roles";
import { OPERATIONS_CONTROL_ROLES } from "./operations-control-policy";
import { KIND_VIEW_ROLES, WAREHOUSE_VIEW_ROLES } from "./warehouseAccess";

export interface NavPage {
  id: string;
  label: string;
  href: string;
  roles: readonly UserRole[];
  badgeCount?: number;
}

export interface NavSubFunction {
  id: string;
  label: string;
  /** قايمة مطوية (details) في السايدبار: بتتفتح لو فيها الصفحة الحالية. */
  collapsible?: boolean;
  roles: readonly UserRole[];
  pages: readonly NavPage[];
}

const OPERATIONS_CASE_VIEW_ROLES = OPERATIONS_CONTROL_ROLES.caseView;

export interface NavDepartment {
  id: string;
  label: string;
  icon: string; // اسم أيقونة Font Awesome، مثال: "chart-line"
  roles: readonly UserRole[];
  subFunctions: readonly NavSubFunction[];
}

const TOP_MGMT: readonly UserRole[] = ["chairman", "executive_manager"];
/** نفس APPROVER_ROLES في src/lib/approvalsInbox.ts. */
const APPROVERS: readonly UserRole[] = ["chairman", "executive_manager", "sales_manager", "purchasing_manager", "hr_manager", "production_manager", "operations_manager"];

export const DEPARTMENTS: readonly NavDepartment[] = [
  {
    id: "top-management",
    label: "الإدارة العليا",
    icon: "landmark",
    roles: TOP_MGMT,
    subFunctions: [
      {
        id: "governance",
        label: "الإدارة والمتابعة",
        roles: TOP_MGMT,
        pages: [
          // الحوكمة والاعتمادات بقت في /v2/staff/approvals (قسم «الاعتمادات») بعد 39ب.
          { id: "settings", label: "الإعدادات", href: "/v2/staff/settings", roles: ["chairman"] },
          // واجهة /v2 بدل صفحة الصحة القديمة (اتمسحت): نفس الفحوصات + فحوصات حقيقية بشرح بسيط.
          { id: "system-health", label: "صحة النظام", href: "/v2/staff/system-health", roles: TOP_MGMT },
          { id: "activity", label: "سجل النشاط", href: "/v2/staff/activity", roles: TOP_MGMT },
          { id: "reports", label: "التقارير", href: "/v2/staff/reports", roles: TOP_MGMT },
          { id: "ledger", label: "الحسابات والقيود", href: "/v2/staff/ledger", roles: TOP_MGMT },
        ],
      },
    ],
  },
  {
    id: "approvals",
    label: "الاعتمادات",
    icon: "shield-halved",
    roles: APPROVERS,
    subFunctions: [
      {
        id: "approvals-inbox",
        label: "صندوق الاعتمادات",
        roles: APPROVERS,
        pages: [{ id: "approvals", label: "صندوق الاعتمادات", href: "/v2/staff/approvals", roles: APPROVERS }],
      },
    ],
  },
  {
    id: "foundation-data",
    label: "البيانات الأساسية",
    icon: "database",
    roles: ["chairman", "executive_manager", "operations_manager", "production_manager", "warehouse_manager"],
    subFunctions: [
      {
        id: "foundation-data-main",
        label: "البيانات الأساسية",
        roles: ["chairman", "executive_manager", "operations_manager", "production_manager", "warehouse_manager"],
        pages: [
          { id: "foundation", label: "البيانات الأساسية", href: "/v2/staff/foundation", roles: ["chairman", "executive_manager", "operations_manager", "production_manager", "warehouse_manager"] },
        ],
      },
    ],
  },
  {
    id: "sales",
    label: "المبيعات",
    icon: "cart-shopping",
    roles: ["chairman", "executive_manager", "sales_manager", "online_seller", "offline_seller", "hr", "hr_manager"],
    subFunctions: [
      {
        id: "sales-online",
        label: "المبيعات أونلاين (من البوابة)",
        roles: ["chairman", "executive_manager", "sales_manager", "online_seller", "hr", "hr_manager"],
        pages: [
          { id: "sales-online", label: "فواتير الأونلاين", href: "/v2/staff/sales?channel=website", roles: ["chairman", "executive_manager", "sales_manager", "online_seller", "hr", "hr_manager"] },
          { id: "quotes", label: "عروض الأسعار", href: "/v2/staff/quotes", roles: ["chairman", "executive_manager", "sales_manager", "online_seller", "hr", "hr_manager"] },
          { id: "reports", label: "تقرير المبيعات", href: "/v2/staff/reports", roles: ["sales_manager"] },
        ],
      },
      {
        id: "sales-offline",
        label: "المبيعات أوفلاين",
        roles: ["chairman", "executive_manager", "sales_manager", "offline_seller", "hr", "hr_manager"],
        pages: [
          { id: "sales-offline", label: "فواتير الأوفلاين", href: "/v2/staff/sales?channel=direct", roles: ["chairman", "executive_manager", "sales_manager", "offline_seller", "hr", "hr_manager"] },
          { id: "quotes-offline", label: "عروض الأسعار", href: "/v2/staff/quotes", roles: ["chairman", "executive_manager", "sales_manager", "offline_seller", "hr", "hr_manager"] },
        ],
      },
      {
        id: "sales-customers",
        label: "العملاء",
        roles: ["chairman", "executive_manager", "sales_manager", "online_seller", "offline_seller", "hr", "hr_manager"],
        pages: [
          { id: "contacts", label: "الموردون والعملاء", href: "/v2/staff/contacts", roles: ["chairman", "executive_manager", "sales_manager", "online_seller", "offline_seller", "hr", "hr_manager"] },
          { id: "portal-orders", label: "طلبات بوابة العملاء", href: "/v2/admin/portal-orders", roles: ["chairman", "executive_manager", "sales_manager", "online_seller", "offline_seller", "hr", "hr_manager"] },
          { id: "order-feedback", label: "شكاوى وتقييمات العملاء", href: "/v2/staff/order-feedback", roles: ["chairman", "executive_manager", "sales_manager", "online_seller", "hr", "hr_manager"] },
        ],
      },
      {
        id: "sales-returns",
        label: "المرتجعات",
        roles: ["chairman", "executive_manager", "sales_manager", "online_seller", "offline_seller"],
        pages: [
          { id: "sales-returns", label: "مرتجعات المبيعات", href: "/v2/staff/sales-returns", roles: ["chairman", "executive_manager", "sales_manager", "online_seller", "offline_seller"] },
        ],
      },
      {
        id: "sales-production",
        label: "متابعة الإنتاج",
        roles: ["sales_manager", "hr", "hr_manager"],
        pages: [
          { id: "production", label: "أوامر الإنتاج", href: "/v2/staff/production?tab=orders", roles: ["sales_manager", "hr", "hr_manager"] },
        ],
      },
    ],
  },
  {
    id: "production",
    label: "الإنتاج",
    icon: "industry",
    roles: ["production_operator", "chairman", "executive_manager", "operations_manager", "production_manager", "supervisor", "production_controller", "production_quality_controller", "warehouse_manager", "hr", "hr_manager"],
    subFunctions: [
      {
        id: "production-orders",
        label: "أوامر الإنتاج",
        roles: ["chairman", "executive_manager", "operations_manager", "production_manager", "production_controller", "supervisor"],
        pages: [
          { id: "production", label: "أوامر الإنتاج", href: "/v2/staff/production?tab=orders", roles: ["chairman", "executive_manager", "operations_manager", "production_manager", "production_controller", "supervisor"] },
        ],
      },
      {
        id: "production-control",
        label: "مركز التحكم بالإنتاج",
        roles: ["chairman", "production_manager", "production_controller", "warehouse_manager", "supervisor", "production_quality_controller"],
        pages: [
          { id: "production-control", label: "مركز التحكم بالإنتاج", href: "/v2/staff/production?tab=execution", roles: ["chairman", "production_manager", "production_controller", "warehouse_manager", "supervisor", "production_quality_controller"] },
        ],
      },
      {
        id: "production-reports",
        label: "تقارير الإنتاج",
        roles: ["production_manager", "operations_manager"],
        pages: [
          { id: "reports", label: "تقارير الإنتاج", href: "/v2/staff/reports", roles: ["production_manager", "operations_manager"] },
        ],
      },
      {
        id: "production-requests",
        label: "طلبات الإنتاج",
        roles: ["chairman", "supervisor", "production_manager"],
        pages: [
          { id: "production-requests", label: "طلبات الإنتاج", href: "/v2/staff/production?tab=requests", roles: ["chairman", "supervisor", "production_manager", "warehouse_manager"] },
        ],
      },
      {
        id: "engineering",
        label: "الهندسة ووصفات التصنيع",
        roles: ["chairman", "hr", "hr_manager", "production_manager", "supervisor", "production_controller", "production_quality_controller"],
        pages: [
          { id: "engineering", label: "الهندسة ووصفات التصنيع", href: "/v2/staff/engineering", roles: ["chairman", "hr", "hr_manager", "production_manager", "supervisor", "production_controller", "production_quality_controller"] },
        ],
      },
      {
        id: "execution-control",
        label: "التنفيذ والجودة والتتبع",
        roles: ["chairman", "production_manager", "production_controller", "supervisor", "production_quality_controller"],
        pages: [
          { id: "execution-control", label: "التنفيذ والجودة والتتبع", href: "/v2/staff/production?tab=quality", roles: ["chairman", "production_manager", "production_controller", "supervisor", "production_quality_controller"] },
        ],
      },
      {
        id: "my-work",
        label: "شغلي",
        roles: ["chairman", "production_operator", "supervisor"],
        pages: [
          { id: "my-work", label: "شغلي (كروت التشغيل بتاعتي)", href: "/v2/staff/my-work", roles: ["chairman", "production_operator", "supervisor"] },
        ],
      },
      {
        id: "packing",
        label: "التعبئة (كراتين QR)",
        roles: ["chairman", "production_operator", "supervisor", "production_manager", "production_controller"],
        pages: [
          { id: "packing", label: "التعبئة وطباعة الاستيكر", href: "/v2/staff/packing", roles: ["chairman", "production_operator", "supervisor", "production_manager", "production_controller"] },
        ],
      },
      {
        id: "planning",
        label: "التخطيط و MRP",
        roles: ["chairman", "production_manager", "production_controller", "warehouse_manager"],
        pages: [
          { id: "planning", label: "التخطيط و MRP", href: "/v2/staff/planning", roles: ["chairman", "production_manager", "production_controller", "warehouse_manager"] },
        ],
      },
    ],
  },
  {
    // إدارة المخازن: تلات قوايم مطوية (خام / تحت تشغيل / تام) وجواها مخازن كل نوع. المخازن نفسها بتتضاف ديناميكيًا من /nav
    // (مخزن لكل زرار + «مخزن جديد» للإدارة ومدير المخازن) بحسب الدور ونطاق أمين المخزن.
    id: "warehouse-mgmt",
    label: "إدارة المخازن",
    icon: "warehouse",
    roles: WAREHOUSE_VIEW_ROLES as readonly UserRole[],
    subFunctions: [
      {
        // المخزون العام (كان قسم «المخزن» القديم، اتدمج هنا في W1 من غير ما أي رابط أو صلاحية تتغير).
        id: "wh-overview",
        label: "المخزون",
        roles: ["chairman", "executive_manager", "warehouse_manager", "storekeeper"],
        pages: [
          // «المواد الخام» اتشالت من القايمة (نفس الصفحة بفلتر الفئة، ومخازن الخامات بتغطيها). الرابط ?cat=raw_material لسه شغّال.
          { id: "inventory", label: "أصناف المخزون", href: "/v2/staff/stock", roles: ["chairman", "warehouse_manager", "storekeeper"] },
          { id: "movements", label: "حركات المخزون", href: "/v2/staff/stock-movements", roles: ["chairman", "executive_manager", "warehouse_manager", "storekeeper"] },
          { id: "reports", label: "تقرير المخزون", href: "/v2/staff/reports", roles: ["warehouse_manager"] },
        ],
      },
      { id: "wh-raw", label: "مخازن الخامات", collapsible: true, roles: KIND_VIEW_ROLES.raw as readonly UserRole[], pages: [{ id: "wh-raw-all", label: "كل مخازن الخامات", href: "/v2/staff/warehouses?kind=raw&wh=all", roles: KIND_VIEW_ROLES.raw as readonly UserRole[] }, { id: "purchases-receive", label: "استلام وفحص الخامات", href: "/v2/staff/purchases", roles: ["chairman", "warehouse_manager", "storekeeper"] }] },
      { id: "wh-wip", label: "مخازن تحت التشغيل", collapsible: true, roles: KIND_VIEW_ROLES.wip as readonly UserRole[], pages: [{ id: "wh-wip-all", label: "كل مخازن تحت التشغيل", href: "/v2/staff/warehouses?kind=wip&wh=all", roles: KIND_VIEW_ROLES.wip as readonly UserRole[] }] },
      { id: "wh-finished", label: "مخازن المنتج التام", collapsible: true, roles: KIND_VIEW_ROLES.finished as readonly UserRole[], pages: [{ id: "wh-finished-all", label: "كل مخازن المنتج التام", href: "/v2/staff/warehouses?kind=finished&wh=all", roles: KIND_VIEW_ROLES.finished as readonly UserRole[] }] },
      {
        // قرارات المخزن على أوامر وطلبات الإنتاج (كانت في القسم القديم).
        id: "wh-production",
        label: "طلبات الإنتاج",
        roles: ["chairman", "warehouse_manager", "storekeeper"],
        pages: [
          { id: "production-requests-warehouse", label: "طلبات إنتاج بانتظار المخزن", href: "/v2/staff/production?tab=requests", roles: ["chairman", "warehouse_manager", "storekeeper"] },
          { id: "factory-warehouse-manager", label: "قرار خامات أوامر الإنتاج", href: "/v2/staff/production?tab=orders", roles: ["chairman", "warehouse_manager", "storekeeper"] },
        ],
      },
      {
        id: "wh-cartons",
        label: "استلام الكراتين",
        roles: ["chairman", "executive_manager", "warehouse_manager", "storekeeper"],
        pages: [
          { id: "carton-receive", label: "استلام كراتين بمسح QR", href: "/v2/staff/carton-receive", roles: ["chairman", "executive_manager", "warehouse_manager", "storekeeper"] },
        ],
      },
      { id: "wh-transfers", label: "التحويلات بين المخازن", roles: WAREHOUSE_VIEW_ROLES as readonly UserRole[], pages: [{ id: "wh-transfers-all", label: "تحويلات بين المخازن", href: "/v2/staff/warehouse-transfers", roles: WAREHOUSE_VIEW_ROLES as readonly UserRole[] }] },
      { id: "wh-counts", label: "الجرد والتسويات", roles: WAREHOUSE_VIEW_ROLES as readonly UserRole[], pages: [{ id: "wh-counts-all", label: "الجرد والتسويات", href: "/v2/staff/stock-counts", roles: WAREHOUSE_VIEW_ROLES as readonly UserRole[] }] },
      { id: "wh-returns", label: "مرتجعات المبيعات", roles: ["chairman", "executive_manager", "warehouse_manager", "storekeeper"], pages: [{ id: "wh-returns-all", label: "استلام وفحص المرتجعات", href: "/v2/staff/sales-returns", roles: ["chairman", "executive_manager", "warehouse_manager", "storekeeper"] }, { id: "wh-supplier-returns-all", label: "مرتجعات الموردين (صرف)", href: "/v2/staff/supplier-returns", roles: ["chairman", "executive_manager", "warehouse_manager", "storekeeper"] }] },
    ],
  },
  {
    id: "purchasing",
    label: "المشتريات",
    icon: "truck-ramp-box",
    roles: ["chairman", "purchasing_manager", "buyer"],
    subFunctions: [
      {
        id: "purchasing-orders",
        label: "أوامر الشراء",
        roles: ["chairman", "purchasing_manager", "buyer"],
        pages: [
          { id: "purchases", label: "الاحتياجات وأوامر الشراء", href: "/v2/staff/purchases", roles: ["chairman", "purchasing_manager", "buyer"] },
          { id: "reports", label: "تقرير المشتريات", href: "/v2/staff/reports", roles: ["purchasing_manager"] },
        ],
      },
      {
        id: "purchasing-returns",
        label: "المرتجعات",
        roles: ["chairman", "purchasing_manager", "buyer"],
        pages: [
          { id: "supplier-returns", label: "مرتجعات الموردين", href: "/v2/staff/supplier-returns", roles: ["chairman", "purchasing_manager", "buyer"] },
        ],
      },
      {
        id: "purchasing-stock",
        label: "المخزون",
        roles: ["chairman", "purchasing_manager", "buyer"],
        pages: [
          // صفحة عرض فقط في الواجهة الجديدة (/v2). صفحات المخزن القديمة فيها أزرار تعديل من غير تحكم بالدور.
          { id: "stock-view", label: "المخزون والمواد الخام", href: "/v2/staff/stock", roles: ["chairman", "purchasing_manager", "buyer"] },
        ],
      },
    ],
  },
  {
    id: "quality",
    label: "الجودة",
    icon: "shield-halved",
    roles: ["chairman", "executive_manager", "operations_manager", "production_manager", "sales_manager", "raw_material_quality_controller", "quality_engineer", "production_quality_controller"],
    subFunctions: [
      {
        id: "quality-control",
        label: "مراقبة الجودة",
        roles: ["chairman", "raw_material_quality_controller", "quality_engineer", "production_quality_controller"],
        pages: [
          { id: "factory-quality-controller", label: "مراقب الجودة", href: "/v2/staff/production?tab=inspect", roles: ["chairman", "raw_material_quality_controller", "quality_engineer", "production_quality_controller"] },
          { id: "raw-material-inspection", label: "فحص الخامات الواردة", href: "/v2/staff/receiving", roles: ["chairman", "raw_material_quality_controller"] },
        ],
      },
      {
        id: "safety-notices",
        label: "السلامة وتتبّع الدفعة",
        roles: ["chairman", "executive_manager", "operations_manager", "production_manager", "quality_engineer", "sales_manager"],
        pages: [
          { id: "safety-notices", label: "إشعارات السلامة", href: "/v2/staff/safety-notices", roles: ["chairman", "executive_manager", "operations_manager", "production_manager", "quality_engineer", "sales_manager"] },
        ],
      },
    ],
  },
  {
    id: "operations",
    label: "العمليات",
    icon: "diagram-project",
    roles: ["chairman", "operations_manager", "executive_manager", "warehouse_manager", "production_manager", "production_controller", "supervisor", "production_quality_controller"],
    subFunctions: [
      {
        id: "operations-hub",
        label: "التحكم في العمليات",
        roles: ["chairman", "operations_manager", "executive_manager", "warehouse_manager", "production_manager", "production_controller", "supervisor", "production_quality_controller"],
        pages: [
          { id: "operations-center", label: "مركز قيادة التشغيل", href: "/v2/staff/operations", roles: OPERATIONS_CASE_VIEW_ROLES },
        ],
      },
    ],
  },
  {
    id: "customer-portal",
    label: "بوابة العملاء",
    icon: "globe",
    roles: ["chairman", "executive_manager", "sales_manager", "online_seller", "offline_seller", "hr", "hr_manager"],
    subFunctions: [
      {
        id: "portal-chat",
        label: "محادثات العملاء",
        roles: ["chairman", "executive_manager", "sales_manager", "online_seller", "offline_seller", "hr", "hr_manager"],
        pages: [
          { id: "chat-staff", label: "محادثات العملاء", href: "/v2/admin/portal-chat", roles: ["chairman", "executive_manager", "sales_manager", "online_seller", "offline_seller", "hr", "hr_manager"] },
        ],
      },
      {
        id: "portal-admin",
        label: "إدارة عملاء البوابة",
        roles: ["chairman", "executive_manager", "sales_manager"],
        pages: [
          { id: "portal-customers-admin", label: "إدارة عملاء البوابة", href: "/v2/admin/portal-customers", roles: ["chairman", "executive_manager", "sales_manager"] },
          { id: "portal-applications-admin", label: "طلبات الانضمام", href: "/v2/admin/portal-applications", roles: ["chairman", "executive_manager", "sales_manager"] },
          { id: "portal-activation-requests-admin", label: "طلبات التفعيل", href: "/v2/admin/portal-activation-requests", roles: ["chairman", "executive_manager", "sales_manager"] },
        ],
      },
    ],
  },
] as const;

/** يفلتر شجرة الأقسام كاملة حسب دور المستخدم — قسم/محور/صفحة يظهروا بس لو دور المستخدم موجود في roles بتاعتهم. */
export function getNavForRole(role: UserRole) {
  return DEPARTMENTS
    .filter((dept) => dept.roles.includes(role))
    .map((dept) => ({
      id: dept.id,
      label: dept.label,
      icon: dept.icon,
      subFunctions: dept.subFunctions
        .filter((sf) => sf.roles.includes(role))
        .map((sf) => ({
          id: sf.id,
          label: sf.label,
          ...(sf.collapsible ? { collapsible: true as const } : {}),
          pages: sf.pages.filter((p) => p.roles.includes(role)),
        }))
        .filter((sf) => sf.pages.length > 0),
    }))
    .filter((dept) => dept.subFunctions.length > 0);
}
