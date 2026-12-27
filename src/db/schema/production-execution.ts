/** @format */

import { boolean, index, integer, jsonb, numeric, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";
import { z } from "zod";
import { productionBatchesTable } from "./operations";
import { productionWorkflowOrdersTable } from "./production-workflow";
import { systemUsersTable } from "./settings";
import { foundationMachinesTable } from "./foundation";

export const productionDowntimesTable = pgTable(
  "production_downtimes",
  {
    id: serial("id").primaryKey(),
    // الدفعة والأمر اختياريين من 0091: ماكينة ممكن تعطل وهي مش شغالة على دفعة (لازم دفعة أو ماكينة)
    batchId: integer("batch_id").references(() => productionBatchesTable.id),
    workflowOrderId: integer("workflow_order_id").references(() => productionWorkflowOrdersTable.id),
    machineId: integer("machine_id").references(() => foundationMachinesTable.id, { onDelete: "set null" }),
    // T4-B (0137): كارت التشغيل اللي حصل عليه التوقف (FK في الهجرة؛ من غير .references هنا لتفادي دورة استيراد مع job-cards)
    jobCardId: integer("job_card_id"),
    reasonCode: text("reason_code").notNull(),
    minutes: integer("minutes").notNull(),
    notes: text("notes"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    recordedBy: integer("recorded_by").notNull().references(() => systemUsersTable.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    batchIdx: index("production_downtimes_batch_idx").on(table.batchId, table.createdAt),
    reasonIdx: index("production_downtimes_reason_idx").on(table.reasonCode),
  }),
);

export const productionOrderNotesTable = pgTable(
  "production_order_notes",
  {
    id: serial("id").primaryKey(),
    workflowOrderId: integer("workflow_order_id").notNull().references(() => productionWorkflowOrdersTable.id),
    batchId: integer("batch_id").references(() => productionBatchesTable.id),
    kind: text("kind").notNull().default("observation"),
    body: text("body").notNull(),
    createdBy: integer("created_by").notNull().references(() => systemUsersTable.id),
    createdByName: text("created_by_name"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    orderIdx: index("production_order_notes_order_idx").on(table.workflowOrderId, table.createdAt),
  }),
);

/** حسم كمية إعادة التشغيل: كمية اتحوّلت من «إعادة» لـ«مقبول»/«هالك» (سجل ثابت، ADR 0082). */
export const productionReworkResolutionsTable = pgTable(
  "production_rework_resolutions",
  {
    id: serial("id").primaryKey(),
    batchId: integer("batch_id").notNull().references(() => productionBatchesTable.id),
    acceptedQty: numeric("accepted_qty", { precision: 14, scale: 3 }).notNull().default("0"),
    scrapQty: numeric("scrap_qty", { precision: 14, scale: 3 }).notNull().default("0"),
    reason: text("reason"),
    resolvedBy: integer("resolved_by").notNull().references(() => systemUsersTable.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    batchIdx: index("production_rework_resolutions_batch_idx").on(table.batchId, table.createdAt),
  }),
);

export const resolveReworkSchema = z.object({
  acceptedQty: z.string().regex(/^\d+(\.\d{1,3})?$/).default("0"),
  scrapQty: z.string().regex(/^\d+(\.\d{1,3})?$/).default("0"),
  reason: z.string().trim().max(500).optional().nullable(),
  reasonCode: z.string().trim().max(40).optional().nullable(),
});

export const NOTE_KINDS = ["observation", "issue", "instruction", "handover"] as const;
export const createOrderNoteSchema = z.object({
  kind: z.enum(NOTE_KINDS).default("observation"),
  body: z.string().trim().min(3, "اكتب الملاحظة (3 حروف على الأقل)").max(1000),
  batchId: z.number().int().positive().optional().nullable(),
});

export const productionOperationConfirmationsTable = pgTable(
  "production_operation_confirmations",
  {
    id: serial("id").primaryKey(),
    batchId: integer("batch_id").notNull().references(() => productionBatchesTable.id),
    workflowOrderId: integer("workflow_order_id").notNull().references(() => productionWorkflowOrdersTable.id),
    operationNo: integer("operation_no").notNull(),
    // Phase 4: was a bare integer with no foreign key; now linked to the
    // Foundation machine register.
    machineId: integer("machine_id").references(
      () => foundationMachinesTable.id,
      { onDelete: "set null" },
    ),
    shiftCode: text("shift_code"),
    goodQty: text("good_qty").notNull(),
    scrapQty: text("scrap_qty").notNull().default("0"),
    reworkQty: text("rework_qty").notNull().default("0"),
    notes: text("notes"),
    recordedBy: integer("recorded_by").notNull().references(() => systemUsersTable.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    batchIdx: index("production_operation_confirmations_batch_idx").on(table.batchId, table.operationNo),
  }),
);

export const productionNcrsTable = pgTable(
  "production_ncrs",
  {
    id: serial("id").primaryKey(),
    ncrNumber: text("ncr_number").notNull().unique(),
    batchId: integer("batch_id").references(() => productionBatchesTable.id),
    workflowOrderId: integer("workflow_order_id").notNull().references(() => productionWorkflowOrdersTable.id),
    defectCode: text("defect_code").notNull(),
    affectedQty: text("affected_qty").notNull(),
    disposition: text("disposition"),
    rootCause: text("root_cause"),
    correctiveAction: text("corrective_action"),
    status: text("status").notNull().default("open"),
    evidence: jsonb("evidence").notNull().default("[]"),
    createdBy: integer("created_by").notNull().references(() => systemUsersTable.id),
    closedBy: integer("closed_by").references(() => systemUsersTable.id),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    queueIdx: index("production_ncrs_queue_idx").on(table.status, table.createdAt),
    batchIdx: index("production_ncrs_batch_idx").on(table.batchId),
  }),
);

export const productionTraceabilityTable = pgTable(
  "production_traceability",
  {
    id: serial("id").primaryKey(),
    batchId: integer("batch_id").notNull().references(() => productionBatchesTable.id),
    workflowOrderId: integer("workflow_order_id").notNull().references(() => productionWorkflowOrdersTable.id),
    traceType: text("trace_type").notNull(), // input_lot | output_lot | shipment
    lotNumber: text("lot_number").notNull(),
    itemCode: text("item_code"),
    quantity: text("quantity"),
    referenceType: text("reference_type"),
    referenceId: integer("reference_id"),
    metadata: jsonb("metadata").notNull().default("{}"),
    recordedBy: integer("recorded_by").notNull().references(() => systemUsersTable.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    lotIdx: index("production_traceability_lot_idx").on(table.lotNumber),
    batchIdx: index("production_traceability_batch_idx").on(table.batchId),
  }),
);

export const createDowntimeSchema = z.object({
  reasonCode: z.string().trim().min(1).max(80),
  minutes: z.number().int().positive(),
  notes: z.string().trim().max(1000).optional().nullable(),
  startedAt: z.string().datetime().optional().nullable(),
  endedAt: z.string().datetime().optional().nullable(),
  machineId: z.number().int().positive().optional().nullable(),
});

/** بدء توقف ماكينة (مفتوح لحد ما حد يقفله). */
export const startStoppageSchema = z.object({
  machineId: z.number().int().positive(),
  reasonCode: z.string().trim().min(1).max(80),
  batchId: z.number().int().positive().optional().nullable(),
  notes: z.string().trim().max(1000).optional().nullable(),
});
export const endStoppageSchema = z.object({
  notes: z.string().trim().max(1000).optional().nullable(),
});

export const createOperationConfirmationSchema = z.object({
  operationNo: z.number().int().positive(),
  machineId: z.number().int().positive().optional().nullable(),
  shiftCode: z.string().trim().max(40).optional().nullable(),
  goodQty: z.string().regex(/^\d+(\.\d{1,3})?$/),
  scrapQty: z.string().regex(/^\d+(\.\d{1,3})?$/).default("0"),
  reworkQty: z.string().regex(/^\d+(\.\d{1,3})?$/).default("0"),
  notes: z.string().trim().max(1000).optional().nullable(),
  // T2-S5: إجباري لما scrapQty > 0 (التحقق في المسار لأنه بيعتمد على كتالوج الأسباب)
  scrapReasonCode: z.string().trim().max(40).optional().nullable(),
});

export const createNcrSchema = z.object({
  batchId: z.number().int().positive().optional().nullable(),
  workflowOrderId: z.number().int().positive(),
  defectCode: z.string().trim().min(1).max(80),
  affectedQty: z.string().regex(/^\d+(\.\d{1,3})?$/),
  disposition: z.enum(["rework", "scrap", "sort", "use_as_is", "hold"]).optional(),
  evidence: z.array(z.record(z.string(), z.unknown())).default([]),
});

export const createTraceabilitySchema = z.object({
  batchId: z.number().int().positive(),
  workflowOrderId: z.number().int().positive(),
  traceType: z.enum(["input_lot", "output_lot", "shipment"]),
  lotNumber: z.string().trim().min(1).max(100),
  itemCode: z.string().trim().max(100).optional().nullable(),
  quantity: z.string().regex(/^\d+(\.\d{1,3})?$/).optional().nullable(),
  referenceType: z.string().trim().max(80).optional().nullable(),
  referenceId: z.number().int().positive().optional().nullable(),
  metadata: z.record(z.string(), z.unknown()).default({}),
});

// T2-S5 (ADR 0084): كتالوج أسباب الهالك (قابل للتعديل من الواجهة، بدون مسح) وسجل الهالك الثابت بسبب لكل كمية.
export const productionScrapReasonsTable = pgTable("production_scrap_reasons", {
  id: serial("id").primaryKey(),
  code: text("code").notNull().unique(),
  label: text("label").notNull(),
  active: boolean("active").notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(100),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const productionScrapEntriesTable = pgTable(
  "production_scrap_entries",
  {
    id: serial("id").primaryKey(),
    batchId: integer("batch_id").notNull().references(() => productionBatchesTable.id),
    workflowOrderId: integer("workflow_order_id").notNull().references(() => productionWorkflowOrdersTable.id),
    source: text("source").notNull(), // confirmation | rework
    qty: numeric("qty", { precision: 14, scale: 3 }).notNull(),
    reasonCode: text("reason_code").notNull().references(() => productionScrapReasonsTable.code),
    note: text("note"),
    recordedBy: integer("recorded_by").notNull().references(() => systemUsersTable.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    batchIdx: index("production_scrap_entries_batch_idx").on(table.batchId),
    reasonIdx: index("production_scrap_entries_reason_idx").on(table.reasonCode, table.createdAt),
    orderIdx: index("production_scrap_entries_order_idx").on(table.workflowOrderId),
  }),
);

export const SCRAP_REASON_CODE_RE = /^[a-z][a-z0-9_]{1,39}$/;
export const createScrapReasonSchema = z.object({
  code: z.string().trim().regex(SCRAP_REASON_CODE_RE, "الكود حروف إنجليزية صغيرة وأرقام و_ (من 2 لـ 40)"),
  label: z.string().trim().min(2).max(80),
  sortOrder: z.number().int().min(0).max(9999).optional(),
});
export const updateScrapReasonSchema = z.object({
  label: z.string().trim().min(2).max(80).optional(),
  active: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(9999).optional(),
});
