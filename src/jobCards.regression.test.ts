// lesson:L29
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { canActOnCard, canTransition, elapsedMinutes, finishQtyError, netRunMinutes, openStoppageBlocksClose, startGateError, stoppageStartError } from "./lib/jobCardsCore";
import { parseRoutingOps } from "./lib/jobCardsRouting";

const m = { active: true, status: "available", calibrationDueDate: null as string | null, maintenanceDueDate: null as string | null };
describe("jobCardsCore — كروت التشغيل (L29)", () => {
  it("الانتقالات: متوزّع→شغّال→خلص، والإلغاء قبل الخلاص، وما فيش رجوع", () => {
    expect(canTransition("assigned", "running")).toBe(true);
    expect(canTransition("running", "done")).toBe(true);
    expect(canTransition("assigned", "done")).toBe(false);
    expect(canTransition("assigned", "cancelled")).toBe(true);
    expect(canTransition("running", "cancelled")).toBe(true);
    for (const from of ["done", "cancelled"] as const) for (const to of ["assigned", "running", "done", "cancelled"] as const) expect(canTransition(from, to)).toBe(false);
  });
  it("بوابة البدء: بالترتيب، واستحقاق اليوم مقبول", () => {
    const today = "2026-12-26";
    expect(startGateError(m, true, today)).toBeNull();
    expect(startGateError({ ...m, active: false }, true, today)?.code).toBe("MACHINE_INACTIVE");
    expect(startGateError({ ...m, status: "maintenance" }, true, today)?.code).toBe("MACHINE_NOT_AVAILABLE");
    expect(startGateError({ ...m, calibrationDueDate: "2026-12-25" }, true, today)?.code).toBe("MACHINE_CALIBRATION_OVERDUE");
    expect(startGateError({ ...m, calibrationDueDate: today }, true, today)).toBeNull();
    expect(startGateError({ ...m, maintenanceDueDate: "2026-01-01" }, true, today)?.code).toBe("MACHINE_MAINTENANCE_OVERDUE");
    expect(startGateError(m, false, today)?.code).toBe("TOOLS_NOT_CHECKED");
  });
  it("نهاية الكارت: كميات صالحة، واحدة على الأقل، والهالك بسبب", () => {
    expect(finishQtyError({ goodQty: "0", scrapQty: "0", reworkQty: "0" })).toBe("QTY_EMPTY");
    expect(finishQtyError({ goodQty: "1.2345", scrapQty: "0", reworkQty: "0" })).toBe("QTY_INVALID");
    expect(finishQtyError({ goodQty: "5", scrapQty: "1", reworkQty: "0" })).toBe("SCRAP_REASON_REQUIRED");
    expect(finishQtyError({ goodQty: "5", scrapQty: "1", reworkQty: "0", scrapReasonCode: "flash" })).toBeNull();
    expect(finishQtyError({ goodQty: "0", scrapQty: "0", reworkQty: "0.001" })).toBeNull();
  });
  it("الصلاحية: المشرف على أي كارت، والعامل بحسابه على كارته بس", () => {
    expect(canActOnCard({ canManage: true, canOwn: false, actorUserId: 1 }, 9)).toBe(true);
    expect(canActOnCard({ canManage: false, canOwn: true, actorUserId: 9 }, 9)).toBe(true);
    expect(canActOnCard({ canManage: false, canOwn: true, actorUserId: 8 }, 9)).toBe(false);
    expect(canActOnCard({ canManage: false, canOwn: true, actorUserId: 9 }, null)).toBe(false);
    expect(canActOnCard({ canManage: false, canOwn: false, actorUserId: 9 }, 9)).toBe(false);
  });
  it("الوقت الفعلي والمسار (camel وsnake)", () => {
    expect(elapsedMinutes("2026-12-26T08:00:00Z", "2026-12-26T09:15:00Z")).toBe(75);
    expect(elapsedMinutes(null, null)).toBeNull();
    const ops = parseRoutingOps([{ operation_no: 20, name: "ترميل", work_center_id: 3 }, { operationNo: 10, name: "قطع", machineId: 4 }, { operationNo: 0 }, null]);
    expect(ops).toEqual([{ operationNo: 10, name: "قطع", workCenterId: null, machineId: 4 }, { operationNo: 20, name: "ترميل", workCenterId: 3, machineId: null }]);
    expect(parseRoutingOps("x")).toEqual([]);
  });
  it("حراسة الكود: النهاية بتمر على التأكيد المشترك، والبدء بالقفل والبوابة، والهجرة بقيودها", () => {
    const route = readFileSync("src/routes/job-cards.ts", "utf8");
    expect(route).toContain("recordOperationConfirmation(");
    expect(route).toContain("startGateError(machine, body.toolsChecked, todayCairo(new Date()))");
    expect(route).toContain('.for("update", { of: productionJobCardsTable })');
    expect(route).toContain("canActOnCard({ ...mode, actorUserId: req.user!.userId }, workerUserId)");
    expect(route).toContain("MACHINE_BUSY");
    const sql = readFileSync("migrations/0136_job_cards.sql", "utf8");
    expect(sql).toContain("production_job_cards_one_running_machine");
    expect(sql).toContain("production_job_cards_one_running_worker");
    expect(sql).toContain('"status" <> \'running\' OR ("started_at" IS NOT NULL AND "tools_checked")');
    expect(readFileSync("src/lib/actionRegistry.ts", "utf8")).toContain('key: "jobCards.own"');
  });
  it("توقف الماكينة على الكارت (T4-B): شغّال بس، مفيش توقفين، والإنهاء/الإلغاء ممنوعين وفيه توقف مفتوح", () => {
    expect(stoppageStartError("running", false)).toBeNull();
    expect(stoppageStartError("assigned", false)?.code).toBe("JOB_CARD_STATE");
    expect(stoppageStartError("done", false)?.code).toBe("JOB_CARD_STATE");
    expect(stoppageStartError("running", true)?.code).toBe("STOPPAGE_ALREADY_OPEN");
    expect(openStoppageBlocksClose(true)?.code).toBe("STOPPAGE_OPEN");
    expect(openStoppageBlocksClose(false)).toBeNull();
    expect(netRunMinutes(90, 25)).toBe(65);
    expect(netRunMinutes(10, 25)).toBe(0);
    expect(netRunMinutes(null, 5)).toBeNull();
  });
  it("حراسة كود التوقف: الربط بالكارت، فحص الماكينة، وبوابة الإنهاء والإلغاء", () => {
    const route = readFileSync("src/routes/job-cards.ts", "utf8");
    expect(route).toContain("/job-cards/:id/stoppage");
    expect(route).toContain("stoppageStartError(card.status as JobCardStatus, !!(await openStoppageOf(tx, id)))");
    expect(route).toContain("MACHINE_STOPPAGE_OPEN");
    expect(route.match(/openStoppageBlocksClose\(!!\(await openStoppageOf\(tx, id\)\)\)/g)?.length).toBe(2);
    expect(readFileSync("migrations/0137_job_card_stoppages.sql", "utf8")).toContain('REFERENCES "production_job_cards"("id")');
  });
});
