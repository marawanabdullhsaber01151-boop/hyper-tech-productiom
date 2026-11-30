/** @format */

import { pgTable, serial, text, numeric, integer, boolean, timestamp, index, unique } from "drizzle-orm/pg-core";
import { inventoryItemsTable } from "./inventory";
import { foundationLocationsTable } from "./foundation";
import { systemUsersTable } from "./settings";

// المخازن (هجرة 0110): مخزن له نوع من تلاتة (raw خام / wip تحت تشغيل / finished تام)، وفي مخزن افتراضي واحد لكل نوع.
export const warehousesTable = pgTable("warehouses", {
  id: serial("id").primaryKey(),
  code: text("code").notNull(),
  name: text("name").notNull(),
  kind: text("kind").notNull(),
  locationId: integer("location_id").references(() => foundationLocationsTable.id, { onDelete: "set null" }),
  isDefault: boolean("is_default").notNull().default(false),
  active: boolean("active").notNull().default(true),
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// رصيد (صنف × مخزن). إجمالي الصنف في inventory_items بيتحسب من مجموع الأرصدة بتريجر في القاعدة.
export const stockBalancesTable = pgTable(
  "stock_balances",
  {
    id: serial("id").primaryKey(),
    itemId: integer("item_id").notNull().references(() => inventoryItemsTable.id, { onDelete: "cascade" }),
    warehouseId: integer("warehouse_id").notNull().references(() => warehousesTable.id),
    qty: numeric("qty", { precision: 12, scale: 3 }).notNull().default("0"),
    reservedQty: numeric("reserved_qty", { precision: 12, scale: 3 }).notNull().default("0"),
    quarantineQty: numeric("quarantine_qty", { precision: 12, scale: 3 }).notNull().default("0"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    itemWh: unique("stock_balances_item_wh_unique").on(t.itemId, t.warehouseId),
    whIdx: index("stock_balances_wh_idx").on(t.warehouseId),
  }),
);

// أمناء المخزن (هجرة 0111): أمين المخزن اللي عنده تعيين بيشتغل في مخازنه بس.
export const warehouseKeepersTable = pgTable(
  "warehouse_keepers",
  {
    id: serial("id").primaryKey(),
    warehouseId: integer("warehouse_id").notNull().references(() => warehousesTable.id, { onDelete: "cascade" }),
    userId: integer("user_id").notNull().references(() => systemUsersTable.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    uniq: unique("warehouse_keepers_unique").on(t.warehouseId, t.userId),
    userIdx: index("warehouse_keepers_user_idx").on(t.userId),
  }),
);

// التحويلات بين المخازن (هجرة 0112): sent → received | rejected | cancelled. الكمية المُرسَلة بتخرج من مخزن المرسل عند التسليم.
export const warehouseTransfersTable = pgTable(
  "warehouse_transfers",
  {
    id: serial("id").primaryKey(),
    number: text("number"),
    fromWarehouseId: integer("from_warehouse_id").notNull().references(() => warehousesTable.id),
    toWarehouseId: integer("to_warehouse_id").notNull().references(() => warehousesTable.id),
    status: text("status").notNull().default("sent"),
    notes: text("notes"),
    closeNote: text("close_note"),
    hasDiff: boolean("has_diff").notNull().default(false),
    createdBy: integer("created_by").references(() => systemUsersTable.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    closedBy: integer("closed_by").references(() => systemUsersTable.id, { onDelete: "set null" }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
  },
  (t) => ({
    statusIdx: index("warehouse_transfers_status_idx").on(t.status, t.createdAt),
  }),
);

export const warehouseTransferLinesTable = pgTable(
  "warehouse_transfer_lines",
  {
    id: serial("id").primaryKey(),
    transferId: integer("transfer_id").notNull().references(() => warehouseTransfersTable.id, { onDelete: "cascade" }),
    itemId: integer("item_id").notNull().references(() => inventoryItemsTable.id),
    qtySent: numeric("qty_sent", { precision: 14, scale: 3 }).notNull(),
    qtyReceived: numeric("qty_received", { precision: 14, scale: 3 }),
    unitCost: numeric("unit_cost", { precision: 14, scale: 4 }),
    diffReason: text("diff_reason"),
  },
  (t) => ({
    uniq: unique("warehouse_transfer_lines_item_unique").on(t.transferId, t.itemId),
  }),
);

// الجرد الدوري والتسويات (هجرة 0113): open → submitted → approved | rejected، وopen|submitted → cancelled.
export const stockCountsTable = pgTable(
  "stock_counts",
  {
    id: serial("id").primaryKey(),
    number: text("number"),
    warehouseId: integer("warehouse_id").notNull().references(() => warehousesTable.id),
    abcClass: text("abc_class"),
    status: text("status").notNull().default("open"),
    notes: text("notes"),
    totalDiffValue: numeric("total_diff_value", { precision: 14, scale: 2 }),
    approvalLevel: text("approval_level"),
    decisionNote: text("decision_note"),
    createdBy: integer("created_by").references(() => systemUsersTable.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    submittedBy: integer("submitted_by").references(() => systemUsersTable.id, { onDelete: "set null" }),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    decidedBy: integer("decided_by").references(() => systemUsersTable.id, { onDelete: "set null" }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
  },
  (t) => ({
    statusIdx: index("stock_counts_status_idx").on(t.status, t.createdAt),
  }),
);

export const stockCountLinesTable = pgTable(
  "stock_count_lines",
  {
    id: serial("id").primaryKey(),
    countId: integer("count_id").notNull().references(() => stockCountsTable.id, { onDelete: "cascade" }),
    itemId: integer("item_id").notNull().references(() => inventoryItemsTable.id),
    abcClass: text("abc_class"),
    systemQty: numeric("system_qty", { precision: 14, scale: 3 }).notNull(),
    countedQty: numeric("counted_qty", { precision: 14, scale: 3 }),
    unitCost: numeric("unit_cost", { precision: 14, scale: 4 }),
    diffReason: text("diff_reason"),
  },
  (t) => ({
    uniq: unique("stock_count_lines_item_unique").on(t.countId, t.itemId),
  }),
);

export type Warehouse = typeof warehousesTable.$inferSelect;
export type StockBalance = typeof stockBalancesTable.$inferSelect;
