import type { ComponentType } from "preact";
import { t } from "../copy";
import { ToastProvider } from "../design/components";
import { ErrorBoundary } from "./ErrorBoundary";
import { Router, usePath, type RouteDef } from "./router";
import { NotFound, portalRoutes } from "../portal/routes";
import { adminRoutes } from "../admin/routes";
import { Login } from "../staff/Login";
import { Home } from "../staff/Home";
import { StaffShell } from "../staff/StaffShell";
import { StaffNotFound } from "../staff/SystemPages";
import { RoleGuard } from "../staff/RoleGuard";
import { PURCHASE_ROLES } from "../staff/purchasingCore";
import { ACTIVITY_PAGE_ROLES, CARTON_PACK_PAGE_ROLES, CARTON_RECEIVE_PAGE_ROLES, MY_WORK_PAGE_ROLES, APPROVALS_PAGE_ROLES, CONTACT_ROLES, ENGINEERING_PAGE_ROLES, FOUNDATION_PAGE_ROLES, HEALTH_ROLES, OPERATIONS_ROLES, PLANNING_PAGE_ROLES, PRODUCTION_PAGE_ROLES, RECEIVING_PAGE_ROLES, FINANCE_PAGE_ROLES, REPORT_PAGE_ROLES, SALES_PAGE_ROLES, SETTINGS_PAGE_ROLES, SALES_RETURN_PAGE_ROLES, FEEDBACK_PAGE_ROLES, SAFETY_PAGE_ROLES, STOCK_MOVEMENT_PAGE_ROLES, STOCK_ROLES, SUPPLIER_RETURN_PAGE_ROLES, WAREHOUSE_PAGE_ROLES } from "../staff/staffRoles";
import { LazyPage } from "./lazyPage";

const loadSales = () => import("../staff/Sales").then((m) => m.Sales as ComponentType<{ key?: string }>);
const loadPurchases = () => import("../staff/Purchases").then((m) => m.Purchases as ComponentType<{ key?: string }>);
const loadContacts = () => import("../staff/Contacts").then((m) => m.Contacts as ComponentType<{ key?: string }>);
const loadOperations = () => import("../staff/Operations").then((m) => m.Operations as ComponentType<{ key?: string }>);
const loadPacking = () => import("../staff/Packing").then((m) => m.Packing as ComponentType<Record<string, never>>);
const loadCartonReceive = () => import("../staff/CartonReceive").then((m) => m.CartonReceive as ComponentType<Record<string, never>>);
const loadMyWork = () => import("../staff/MyWork").then((m) => m.MyWork as ComponentType<Record<string, never>>);
const loadProduction = () => import("../staff/Production").then((m) => m.Production as ComponentType<{ key?: string }>);
const loadFoundation = () => import("../staff/Foundation").then((m) => m.Foundation as ComponentType<{ key?: string }>);
const loadReports = () => import("../staff/Reports").then((m) => m.Reports as ComponentType<Record<string, never>>);
const loadSettings = () => import("../staff/Settings").then((m) => m.Settings as ComponentType<Record<string, never>>);
const loadAccount = () => import("../staff/Account").then((m) => m.Account as ComponentType<Record<string, never>>);
const loadApprovals = () => import("../staff/Approvals").then((m) => m.Approvals as ComponentType<Record<string, never>>);
const loadActivity = () => import("../staff/Activity").then((m) => m.Activity as ComponentType<Record<string, never>>);
const loadLedger = () => import("../staff/Ledger").then((m) => m.Ledger as ComponentType<{ key?: string }>);
const loadQuotes = () => import("../staff/Quotes").then((m) => m.Quotes as ComponentType<{ key?: string }>);
const loadReceiving = () => import("../staff/Receiving").then((m) => m.Receiving as ComponentType<{ key?: string }>);
const loadPlanning = () => import("../staff/Planning").then((m) => m.Planning as ComponentType<{ key?: string }>);
const loadEngineering = () => import("../staff/Engineering").then((m) => m.Engineering as ComponentType<{ key?: string }>);
const loadWarehouseTransfers = () => import("../staff/WarehouseTransfers").then((m) => m.WarehouseTransfers as ComponentType<{ key?: string }>);
const loadSalesReturns = () => import("../staff/SalesReturns").then((m) => m.SalesReturns as ComponentType<{ key?: string }>);
const loadStockMovements = () => import("../staff/StockMovements").then((m) => m.StockMovements as ComponentType<{ key?: string }>);
const loadSafetyNotices = () => import("../staff/SafetyNotices").then((m) => m.SafetyNotices as ComponentType<{ key?: string }>);
const loadOrderFeedback = () => import("../staff/OrderFeedback").then((m) => m.OrderFeedback as ComponentType<{ key?: string }>);
const loadSupplierReturns = () => import("../staff/SupplierReturns").then((m) => m.SupplierReturns as ComponentType<{ key?: string }>);
const loadStockCounts = () => import("../staff/StockCounts").then((m) => m.StockCounts as ComponentType<{ key?: string }>);
const loadWarehouses = () => import("../staff/Warehouses").then((m) => m.Warehouses as ComponentType<{ key?: string }>);
const loadStock = () => import("../staff/Stock").then((m) => m.Stock as ComponentType<{ key?: string }>);
const loadTasks = () => import("../staff/Tasks").then((m) => m.Tasks as ComponentType<{ key?: string }>);
const loadGuide = () => import("../staff/Guide").then((m) => m.Guide as ComponentType<Record<string, never>>);
const loadVerify = () => import("../staff/Verify").then((m) => m.Verify as ComponentType<Record<string, never>>);
const loadHealth = () => import("../staff/SystemHealth").then((m) => m.SystemHealth as ComponentType<Record<string, never>>);

/** صفحات الموظفين: كلها بتتعرض جوّه غلاف واحد (سايدبار + هيدر). أي صفحة جديدة بتتحط هنا. */
export const staffRoutes: RouteDef[] = [
  { path: "/staff", render: () => <Home /> },
  { path: "/staff/sales", render: () => <RoleGuard roles={SALES_PAGE_ROLES}><LazyPage key={location.search} load={loadSales} props={{}} /></RoleGuard> },
  { path: "/staff/purchases", render: () => <RoleGuard roles={PURCHASE_ROLES}><LazyPage key={location.search} load={loadPurchases} props={{}} /></RoleGuard> },
  { path: "/staff/contacts", render: () => <RoleGuard roles={CONTACT_ROLES}><LazyPage key={location.search} load={loadContacts} props={{}} /></RoleGuard> },
  { path: "/staff/operations", render: () => <RoleGuard roles={OPERATIONS_ROLES}><LazyPage key={location.search} load={loadOperations} props={{}} /></RoleGuard> },
  { path: "/staff/production", render: () => <RoleGuard roles={PRODUCTION_PAGE_ROLES}><LazyPage key={location.search} load={loadProduction} props={{}} /></RoleGuard> },
  { path: "/staff/packing", render: () => <RoleGuard roles={CARTON_PACK_PAGE_ROLES}><LazyPage load={loadPacking} props={{}} /></RoleGuard> },
  { path: "/staff/carton-receive", render: () => <RoleGuard roles={CARTON_RECEIVE_PAGE_ROLES}><LazyPage load={loadCartonReceive} props={{}} /></RoleGuard> },
  { path: "/staff/my-work", render: () => <RoleGuard roles={MY_WORK_PAGE_ROLES}><LazyPage load={loadMyWork} props={{}} /></RoleGuard> },
  { path: "/staff/reports", render: () => <RoleGuard roles={REPORT_PAGE_ROLES}><LazyPage load={loadReports} props={{}} /></RoleGuard> },
  { path: "/staff/settings", render: () => <RoleGuard roles={SETTINGS_PAGE_ROLES}><LazyPage load={loadSettings} props={{}} /></RoleGuard> },
  { path: "/staff/account", render: () => <LazyPage load={loadAccount} props={{}} /> },
  { path: "/staff/approvals", render: () => <RoleGuard roles={APPROVALS_PAGE_ROLES}><LazyPage load={loadApprovals} props={{}} /></RoleGuard> },
  { path: "/staff/activity", render: () => <RoleGuard roles={ACTIVITY_PAGE_ROLES}><LazyPage load={loadActivity} props={{}} /></RoleGuard> },
  { path: "/staff/ledger", render: () => <RoleGuard roles={FINANCE_PAGE_ROLES}><LazyPage key={location.search} load={loadLedger} props={{}} /></RoleGuard> },
  { path: "/staff/quotes", render: () => <RoleGuard roles={SALES_PAGE_ROLES}><LazyPage key={location.search} load={loadQuotes} props={{}} /></RoleGuard> },
  { path: "/staff/receiving", render: () => <RoleGuard roles={RECEIVING_PAGE_ROLES}><LazyPage key={location.search} load={loadReceiving} props={{}} /></RoleGuard> },
  { path: "/staff/foundation", render: () => <RoleGuard roles={FOUNDATION_PAGE_ROLES}><LazyPage key={location.search} load={loadFoundation} props={{}} /></RoleGuard> },
  { path: "/staff/planning", render: () => <RoleGuard roles={PLANNING_PAGE_ROLES}><LazyPage load={loadPlanning} props={{}} /></RoleGuard> },
  { path: "/staff/engineering", render: () => <RoleGuard roles={ENGINEERING_PAGE_ROLES}><LazyPage key={location.search} load={loadEngineering} props={{}} /></RoleGuard> },
  { path: "/staff/warehouse-transfers", render: () => <RoleGuard roles={WAREHOUSE_PAGE_ROLES}><LazyPage load={loadWarehouseTransfers} props={{}} /></RoleGuard> },
  { path: "/staff/sales-returns", render: () => <RoleGuard roles={SALES_RETURN_PAGE_ROLES}><LazyPage key={location.search} load={loadSalesReturns} props={{}} /></RoleGuard> },
  { path: "/staff/stock-movements", render: () => <RoleGuard roles={STOCK_MOVEMENT_PAGE_ROLES}><LazyPage load={loadStockMovements} props={{}} /></RoleGuard> },
  { path: "/staff/safety-notices", render: () => <RoleGuard roles={SAFETY_PAGE_ROLES}><LazyPage load={loadSafetyNotices} props={{}} /></RoleGuard> },
  { path: "/staff/order-feedback", render: () => <RoleGuard roles={FEEDBACK_PAGE_ROLES}><LazyPage load={loadOrderFeedback} props={{}} /></RoleGuard> },
  { path: "/staff/supplier-returns", render: () => <RoleGuard roles={SUPPLIER_RETURN_PAGE_ROLES}><LazyPage key={location.search} load={loadSupplierReturns} props={{}} /></RoleGuard> },
  { path: "/staff/stock-counts", render: () => <RoleGuard roles={WAREHOUSE_PAGE_ROLES}><LazyPage load={loadStockCounts} props={{}} /></RoleGuard> },
  { path: "/staff/warehouses", render: () => <RoleGuard roles={WAREHOUSE_PAGE_ROLES}><LazyPage key={location.search} load={loadWarehouses} props={{}} /></RoleGuard> },
  { path: "/staff/stock", render: () => <RoleGuard roles={STOCK_ROLES}><LazyPage key={location.search} load={loadStock} props={{}} /></RoleGuard> },
  { path: "/staff/guide", render: () => <LazyPage load={loadGuide} props={{}} /> },
  { path: "/staff/tasks", render: () => <LazyPage key={location.search} load={loadTasks} props={{}} /> },
  { path: "/staff/system-health", render: () => <RoleGuard roles={HEALTH_ROLES}><LazyPage load={loadHealth} props={{}} /></RoleGuard> },
  ...adminRoutes,
];

/** الدخول والبوابة بره الغلاف. */
export const routes: RouteDef[] = [{ path: "/login", render: () => <Login /> }, { path: "/verify", render: () => <LazyPage load={loadVerify} props={{}} /> }, ...portalRoutes, ...staffRoutes];

const isStaffPath = (p: string) => p === "/staff" || p.startsWith("/staff/") || p === "/admin" || p.startsWith("/admin/");

export function App() {
  const path = usePath();
  return (
    <ErrorBoundary resetKey={path}>
      <ToastProvider>
        <a class="sr-only" href="#main">
          {t("a11y.skip")}
        </a>
        {isStaffPath(path) ? (
          <StaffShell path={path}>
            <Router routes={staffRoutes} notFound={() => <StaffNotFound />} />
          </StaffShell>
        ) : (
          <main id="main">
            <Router routes={routes} notFound={() => <NotFound />} />
          </main>
        )}
      </ToastProvider>
    </ErrorBoundary>
  );
}
