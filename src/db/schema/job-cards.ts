/** @format */
// T4-A (ADR 0086): عمال المصنع + كروت التشغيل.
import { boolean, date, index, integer, numeric, pgTable, serial, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { productionBatchesTable } from "./operations";
import { productionWorkflowOrdersTable } from "./production-workflow";
import { productionOperationConfirmationsTable, productionScrapReasonsTable } from "./production-execution";
import { systemUsersTable } from "./settings";
import { foundationMachinesTable, foundationWorkCentersTable } from "./foundation";
import { warehousesTable } from "./warehouses";

export const factoryWorkersTable = pgTable("factory_workers", {
  id: serial("id").primaryKey(),
  code: text("code").notNull().unique(),
  name: text("name").notNull(),
  userId: integer("user_id").unique().references(() => systemUsersTable.id),
  active: boolean("active").notNull().default(true),
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// T4-D (ADR 0089): إقفال الوردية — لقطة مجاميع ثابتة، والكروت المنتهية بتتربط بيها.
export const productionShiftClosuresTable = pgTable(
  "production_shift_closures",
  {
    id: serial("id").primaryKey(),
    closureNumber: text("closure_number").notNull().unique(),
    closureDate: date("closure_date").notNull(),
    shiftCode: text("shift_code"),
    cardsCount: integer("cards_count").notNull(),
    goodQty: numeric("good_qty", { precision: 14, scale: 3 }).notNull(),
    scrapQty: numeric("scrap_qty", { precision: 14, scale: 3 }).notNull(),
    reworkQty: numeric("rework_qty", { precision: 14, scale: 3 }).notNull(),
    stoppageMinutes: integer("stoppage_minutes").notNull().default(0),
    notes: text("notes"),
    closedBy: integer("closed_by").notNull().references(() => systemUsersTable.id),
    closedAt: timestamp("closed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({ dateIdx: index("production_shift_closures_date_idx").on(table.closureDate.desc(), table.id.desc()) }),
);

export const productionJobCardsTable = pgTable(
  "production_job_cards",
  {
    id: serial("id").primaryKey(),
    cardNumber: text("card_number").notNull().unique(),
    workflowOrderId: integer("workflow_order_id").notNull().references(() => productionWorkflowOrdersTable.id),
    batchId: integer("batch_id").notNull().references(() => productionBatchesTable.id),
    operationNo: integer("operation_no").notNull(),
    operationName: text("operation_name").notNull(),
    workCenterId: integer("work_center_id").references(() => foundationWorkCentersTable.id),
    machineId: integer("machine_id").notNull().references(() => foundationMachinesTable.id),
    workerId: integer("worker_id").notNull().references(() => factoryWorkersTable.id),
    shiftCode: text("shift_code"),
    plannedQty: numeric("planned_qty", { precision: 14, scale: 3 }).notNull(),
    goodQty: numeric("good_qty", { precision: 14, scale: 3 }).notNull().default("0"),
    scrapQty: numeric("scrap_qty", { precision: 14, scale: 3 }).notNull().default("0"),
    reworkQty: numeric("rework_qty", { precision: 14, scale: 3 }).notNull().default("0"),
    scrapReasonCode: text("scrap_reason_code").references(() => productionScrapReasonsTable.code),
    status: text("status").notNull().default("assigned"),
    toolsChecked: boolean("tools_checked").notNull().default(false),
    startedAt: timestamp("started_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    confirmationId: integer("confirmation_id").references(() => productionOperationConfirmationsTable.id),
    cancelReason: text("cancel_reason"),
    notes: text("notes"),
    createdBy: integer("created_by").notNull().references(() => systemUsersTable.id),
    startedBy: integer("started_by").references(() => systemUsersTable.id),
    finishedBy: integer("finished_by").references(() => systemUsersTable.id),
    shiftClosureId: integer("shift_closure_id").references(() => productionShiftClosuresTable.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    oneRunningMachine: uniqueIndex("production_job_cards_one_running_machine").on(table.machineId).where(sql`${table.status} = 'running'`),
    oneRunningWorker: uniqueIndex("production_job_cards_one_running_worker").on(table.workerId).where(sql`${table.status} = 'running'`),
    orderIdx: index("production_job_cards_order_idx").on(table.workflowOrderId, table.status),
    batchIdx: index("production_job_cards_batch_idx").on(table.batchId),
    workerIdx: index("production_job_cards_worker_idx").on(table.workerId, table.status),
  }),
);

const qty = z.string().regex(/^\d+(\.\d{1,3})?$/, "كمية غير صالحة (حد أقصى 3 منازل)");
// تسليم ناتج الكارت لمخزن (سجل عهدة من غير حركة مخزون — الإضافة بتحصل مرة واحدة عند تأكيد تسليم الأمر). مفيش حذف: إلغاء بسبب.
export const productionOutputHandoversTable = pgTable(
  "production_output_handovers",
  {
    id: serial("id").primaryKey(),
    jobCardId: integer("job_card_id").notNull().references(() => productionJobCardsTable.id),
    warehouseId: integer("warehouse_id").notNull().references(() => warehousesTable.id),
    qty: numeric("qty", { precision: 12, scale: 3 }).notNull(),
    notes: text("notes"),
    handedBy: integer("handed_by").notNull().references(() => systemUsersTable.id),
    handedAt: timestamp("handed_at", { withTimezone: true }).notNull().defaultNow(),
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    voidedBy: integer("voided_by").references(() => systemUsersTable.id),
    voidReason: text("void_reason"),
  },
  (table) => ({
    cardIdx: index("production_output_handovers_card_idx").on(table.jobCardId),
    whIdx: index("production_output_handovers_wh_idx").on(table.warehouseId),
  }),
);

export const createFactoryWorkerSchema = z.object({
  code: z.string().trim().min(1).max(20),
  name: z.string().trim().min(2).max(80),
  userId: z.number().int().positive().optional().nullable(),
  notes: z.string().trim().max(300).optional().nullable(),
});
export const updateFactoryWorkerSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  userId: z.number().int().positive().nullable().optional(),
  active: z.boolean().optional(),
  notes: z.string().trim().max(300).nullable().optional(),
});
export const createJobCardSchema = z.object({
  batchId: z.number().int().positive(),
  operationNo: z.number().int().min(1).max(999),
  operationName: z.string().trim().min(2).max(120).optional(),
  machineId: z.number().int().positive(),
  workerId: z.number().int().positive(),
  shiftCode: z.string().trim().max(40).optional().nullable(),
  plannedQty: qty.refine((v) => Number(v) > 0, "الكمية لازم تكون أكبر من صفر"),
  notes: z.string().trim().max(500).optional().nullable(),
});
export const startJobCardSchema = z.object({ toolsChecked: z.boolean() });
export const finishJobCardSchema = z.object({
  goodQty: qty.default("0"),
  scrapQty: qty.default("0"),
  reworkQty: qty.default("0"),
  scrapReasonCode: z.string().trim().max(40).optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
});
export const cancelJobCardSchema = z.object({ reason: z.string().trim().min(3, "اكتب سبب الإلغاء (3 حروف على الأقل)").max(300) });
export const handoverSchema = z.object({
  warehouseId: z.number().int().positive(),
  qty: z.union([z.string().max(24), z.number()]),
  notes: z.string().trim().max(300).optional().nullable(),
});
export const voidHandoverSchema = z.object({ reason: z.string().trim().min(3, "اكتب سبب الإلغاء (3 حروف على الأقل)").max(300) });
export const closeShiftSchema = z.object({
  closureDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  shiftCode: z.string().trim().max(40).optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
});
