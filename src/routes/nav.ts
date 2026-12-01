/** @format */

import { Router } from "express";
import { requireAuth } from "../middleware/auth";
import { getNavForRole } from "../lib/departments";
import { db, operationsCasesTable, systemUsersTable } from "../db";
import { roleLabel } from "../lib/roleLabels";
import { count, eq } from "drizzle-orm";
import type { UserRole } from "../lib/roles";
import { warehousesTable } from "../db/schema";
import { asc } from "drizzle-orm";
import { canManageWarehouses, inScope } from "../lib/warehouseAccess";
import { warehouseScopeOf } from "../lib/warehouseScope";

const router = Router();
const PENDING_CASES_CACHE_MS = 15_000;
let pendingCasesCache: { value: number; expiresAt: number } | null = null;

async function getPendingOperationsCasesCount() {
  const now = Date.now();
  if (pendingCasesCache && pendingCasesCache.expiresAt > now) {
    return pendingCasesCache.value;
  }

  const [result] = await db
    .select({ count: count(operationsCasesTable.id) })
    .from(operationsCasesTable)
    .where(eq(operationsCasesTable.status, "received"));
  const value = Number(result?.count ?? 0);
  pendingCasesCache = { value, expiresAt: now + PENDING_CASES_CACHE_MS };
  return value;
}

/**
 * GET /api/v1/nav
 * ✅ يرجّع شجرة التنقل (قسم → محور → صفحة) مفلترة حسب دور المستخدم
 * الحالي فقط — هذا هو المصدر الوحيد اللي الفرونت إند لازم يبني بيه
 * الـ sidebar وصفحة اختيار الأقسام (index.html)، بدل القائمة الثابتة
 * القديمة اللي كانت بتعرض كل الصفحات لكل الناس بغض النظر عن الدور.
 *
 * كمان بيرجّع:
 *  - singleDepartment: true لو المستخدم عنده قسم واحد بس → الفرونت إند
 *    لازم يوجهه مباشرة للوحة القسم ده، مش لصفحة اختيار الأقسام.
 *  - homeHref: أول صفحة في أول محور في القسم الوحيد بتاعه (لو عنده قسم واحد).
 *
 * ⚠️ هذا الـ endpoint للعرض/التنقل بس. الحماية الحقيقية لكل صفحة تبقى
 * دايمًا مسؤولية data-allowed-roles + page-guard.js في الفرونت إند،
 * وPERMISSIONS + requireRole/requirePermission في كل route بالباك إند.
 */
router.get("/nav", requireAuth, async (req, res, next) => {
  try {
    const role = req.user!.role as UserRole;
    let departments = getNavForRole(role);
    const canViewOperationsInbox = departments.some((department) =>
      department.subFunctions.some((subFunction) =>
        subFunction.pages.some(
          (page) => page.id === "operations-center",
        ),
      ),
    );
    if (canViewOperationsInbox) {
      const pendingOperationsCases = await getPendingOperationsCasesCount();
      departments = departments.map((department) => ({
        ...department,
        subFunctions: department.subFunctions.map((subFunction) => ({
          ...subFunction,
          pages: subFunction.pages.map((page) =>
            page.id === "operations-center"
              ? { ...page, badgeCount: pendingOperationsCases }
              : page,
          ),
        })),
      }));
    }

    // إدارة المخازن: كل مخزن نشط (في نطاق الأمين) زرار تحت نوعه، و«مخزن جديد» للإدارة ومدير المخازن
    if (departments.some((d) => d.id === "warehouse-mgmt")) {
      const scope = await warehouseScopeOf(role, req.user!.userId);
      const whs = (await db.select().from(warehousesTable).where(eq(warehousesTable.active, true)).orderBy(asc(warehousesTable.id))).filter((w) => inScope(scope, w.id));
      const manage = canManageWarehouses(role);
      departments = departments.map((d) =>
        d.id !== "warehouse-mgmt"
          ? d
          : {
              ...d,
              subFunctions: d.subFunctions.map((sf) => {
                if (sf.id === "wh-overview" || sf.id === "wh-production") return sf; // صفحات ثابتة مش مخازن
                if (sf.id === "wh-transfers" || sf.id === "wh-counts" || sf.id === "wh-returns") return sf; // صفحة التحويلات ثابتة (مش مخزن)
                const kind = sf.id.replace("wh-", "");
                const own = whs.filter((w) => w.kind === kind).map((w) => ({ id: `wh-${w.id}`, label: w.name, href: `/v2/staff/warehouses?kind=${kind}&wh=${w.id}`, roles: [role] }));
                const add = manage ? [{ id: `wh-new-${kind}`, label: "+ مخزن جديد", href: `/v2/staff/warehouses?kind=${kind}&new=1`, roles: [role] }] : [];
                return { ...sf, pages: [...sf.pages, ...own, ...add] };
              }),
            },
      );
    }

    const singleDepartment = departments.length === 1;
    let homeHref: string | null = null;
    if (singleDepartment) {
      const dept = departments[0];
      const firstSub = dept.subFunctions[0];
      homeHref = firstSub?.pages[0]?.href ?? null;
    }

    // الاسم الكامل للهيدر (الجلسة فيها username بس)
    const [profile] = await db
      .select({ fullName: systemUsersTable.fullName })
      .from(systemUsersTable)
      .where(eq(systemUsersTable.id, req.user!.userId))
      .limit(1);

    res.json({
      role,
      user: {
        name: profile?.fullName ?? req.user!.username,
        role,
        roleLabel: roleLabel(role),
      },
      departments,
      singleDepartment,
      homeHref,
    });
  } catch (err) {
    next(err);
  }
});

export default router;
