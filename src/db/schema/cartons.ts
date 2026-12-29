/** @format */
// T5-A (ADR 0090): الكرتونة — وحدة التعبئة والتتبع (استيكر QR، استلام المخزن بالمسح).
import { index, integer, numeric, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";
import { z } from "zod";
import { productionBatchesTable } from "./operations";
import { productionWorkflowOrdersTable } from "./production-workflow";
import { systemUsersTable } from "./settings";
import { warehousesTable } from "./warehouses";

export const productionCartonsTable = pgTable(
  "production_cartons",
  {
    id: serial("id").primaryKey(),
    cartonCode: text("carton_code").notNull().unique(),
    workflowOrderId: integer("workflow_order_id").notNull().references(() => productionWorkflowOrdersTable.id),
    batchId: integer("batch_id").references(() => productionBatchesTable.id),
    qty: numeric("qty", { precision: 12, scale: 3 }).notNull(),
    lengthM: numeric("length_m", { precision: 8, scale: 3 }),
    status: text("status").notNull().default("packed"),
    printCount: integer("print_count").notNull().default(1),
    packedBy: integer("packed_by").notNull().references(() => systemUsersTable.id),
    packedAt: timestamp("packed_at", { withTimezone: true }).notNull().defaultNow(),
    warehouseId: integer("warehouse_id").references(() => warehousesTable.id),
    receivedBy: integer("received_by").references(() => systemUsersTable.id),
    receivedAt: timestamp("received_at", { withTimezone: true }),
    voidedBy: integer("voided_by").references(() => systemUsersTable.id),
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    voidReason: text("void_reason"),
  },
  (table) => ({ orderIdx: index("production_cartons_order_idx").on(table.workflowOrderId, table.status) }),
);

export const packCartonsSchema = z.object({
  workflowOrderId: z.number().int().positive(),
  qty: z.number().int().positive(),
  count: z.number().int().positive().default(1),
});
export const receiveCartonSchema = z.object({ scan: z.string().min(1).max(64), warehouseId: z.number().int().positive() });
export const voidCartonSchema = z.object({ reason: z.string().trim().min(3, "اكتب سبب الإلغاء (3 حروف على الأقل)").max(300) });
