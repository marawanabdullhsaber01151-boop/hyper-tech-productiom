/** @format */
// T4-A (ADR 0086): عمال المصنع + كروت التشغيل.
import { boolean, index, integer, numeric, pgTable, serial, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { productionBatchesTable } from "./operations";
import { productionWorkflowOrdersTable } from "./production-workflow";
import { productionOperationConfirmationsTable, productionScrapReasonsTable } from "./production-execution";
import { systemUsersTable } from "./settings";
import { foundationMachinesTable, foundationWorkCentersTable } from "./foundation";

export const factoryWorkersTable = pgTable("factory_workers", {
  id: serial("id").primaryKey(),
  code: text("code").notNull().unique(),
  name: text("name").notNull(),
  userId: integer("user_id").unique().references(() => systemUsersTable.id),
  active: boolean("active").notNull().default(true),
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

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
