/** @format */
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { asc, gt } from "drizzle-orm";
import { sql } from "drizzle-orm";
import { auditEventsTable, db } from "../db";
import { AUDIT_FORK_TOLERATED_BEFORE, emptyChainState, verifyAuditBatch } from "./auditChain";
import { loadSettingValues } from "./settingsStore";
import { backupHealth, type LastRun } from "./backupCore";
import { outboxHealth } from "./outboxCore";
import { TRANSFER_STUCK_HOURS } from "./transferCore";
import { RETURN_STALE_DAYS } from "./salesReturnCore";
import { RTV_STALE_DAYS } from "./supplierReturnCore";
import { OPS_TRANSFER_STALE_DAYS } from "./productionSourceCore";
import { CARTON_STALE_DAYS } from "./cartonCore";
import { COUNT_STALE_DAYS } from "./stockCountCore";
import { drainOutbox } from "./outbox";
import { loadBomGraph } from "./bomGraph";
import { loadUnitContexts, lineToStock } from "./lineUnits";
import { findCycle } from "./bomExplosionCore";
import { configHint, suggestAction, summarizeDead, summarizeFailures, type DeadRow, type FailureRow } from "./deliveryDiagnosis";
import { getChannelAdapter } from "./channels/registry";
import { taskHealth } from "./humanTaskCore";
import { DEPARTMENTS, getNavForRole } from "./departments";
import { purgeOldErrorEvents } from "./errorEvents";
import { USER_ROLES, type UserRole } from "./roles";
import {
  agoText,
  buildReport,
  countWord,
  rolesWithoutPages,
  runAll,
  statusFromCount,
  usersWithUnknownRole,
  type CheckDef,
  type CheckOutcome,
  type HealthReport,
} from "./systemHealthCore";

/** صفوف الاستعلام الخام (db.execute). */
async function rows<T = Record<string, unknown>>(q: ReturnType<typeof sql>): Promise<T[]> {
  const r = await db.execute(q);
  return r.rows as T[];
}
async function count(q: ReturnType<typeof sql>): Promise<number> {
  const r = await rows<{ n: number | string }>(q);
  return Number(r[0]?.n ?? 0);
}

const AUDIT_BATCH = 2000;
const AUDIT_MAX_ROWS = 100_000; // سقف عشان الفحص ما يتقلش على جدول ضخم؛ لو اتعدّى بنقول إنه فحص جزئي.

const days = (n: number) => sql`now() - make_interval(days => ${n})`;

const DEFS: CheckDef[] = [
  // ───────── الأساس ─────────
  {
    id: "database",
    group: "base",
    title: "قاعدة البيانات",
    run: async () => {
      const t0 = Date.now();
      await db.execute(sql`SELECT 1`);
      const ms = Date.now() - t0;
      if (ms > 2000) return { status: "bad", message: `قاعدة البيانات شغّالة بس بطيئة جدًا (${ms} م.ث للرد).`, action: "الشاشات هتبقى بطيئة. راجع باقة قاعدة البيانات (Neon) أو اتصل بالدعم الفني." };
      if (ms > 800) return { status: "warn", message: `قاعدة البيانات بترد بس أبطأ من المعتاد (${ms} م.ث).`, action: "لو الإحساس بالبطء مستمر، راجع باقة قاعدة البيانات." };
      return { status: "ok", message: `قاعدة البيانات شغّالة وبترد بسرعة (${ms} م.ث).` };
    },
  },
  {
    id: "migrations",
    group: "base",
    title: "تحديثات هيكل البيانات",
    run: async () => {
      const applied = new Set((await rows<{ filename: string }>(sql`SELECT filename FROM "_migrations_applied"`)).map((r) => r.filename));
      const dir = path.join(process.cwd(), "migrations");
      if (!existsSync(dir)) return { status: "ok", message: `${applied.size} تحديث متطبّق على قاعدة البيانات.` };
      const files = readdirSync(dir).filter((f) => /^\d{4}.*\.sql$/.test(f));
      const missing = files.filter((f) => !applied.has(f)).sort();
      if (missing.length) {
        return {
          status: "bad",
          message: `في ${countWord(missing.length, { one: "تحديث واحد", two: "تحديثين", few: "تحديثات", many: "تحديث" })} على قاعدة البيانات لسه ما اتطبّقش. الكود الجديد ممكن يفشل لحد ما يتطبّق.`,
          action: "شغّل أمر التحديث: npm run db:migrate (أو اطلب من الدعم الفني).",
          count: missing.length,
          examples: missing,
        };
      }
      return { status: "ok", message: `كل التحديثات (${files.length}) متطبّقة.` };
    },
  },
  {
    id: "config",
    group: "base",
    title: "إعدادات التشغيل",
    run: async () => {
      const required = ["DATABASE_URL", "JWT_SECRET"];
      const missing = required.filter((k) => !process.env[k]);
      if (missing.length) return { status: "bad", message: "في إعدادات تشغيل أساسية ناقصة.", action: "أضفها في إعدادات البيئة على Vercel ثم أعد النشر.", examples: missing };
      const weak = (process.env.JWT_SECRET ?? "").length < 32;
      if (weak) return { status: "warn", message: "مفتاح تأمين الجلسات قصير.", action: "غيّره لقيمة عشوائية طولها 32 حرف على الأقل في إعدادات Vercel." };
      return { status: "ok", message: "كل الإعدادات الأساسية موجودة." };
    },
  },

  {
    id: "data_findings",
    group: "base",
    title: "ملاحظات فحص جودة البيانات",
    run: async () => {
      const n = await count(sql`SELECT count(*)::int AS n FROM data_audit_findings WHERE status = 'open'`);
      if (!n) return { status: "ok", message: "مفيش ملاحظات مفتوحة على جودة البيانات." };
      return {
        status: statusFromCount(n, { warnAt: 1, badAt: 50 }),
        message: `في ${countWord(n, { one: "ملاحظة", two: "ملاحظتين", few: "ملاحظات", many: "ملاحظة" })} مفتوحة من فحص جودة البيانات (بيانات ناقصة أو متعارضة).`,
        action: "راجع الملاحظات وصحّح البيانات المتأثرة.",
        count: n,
      };
    },
  },

  {
    id: "backups",
    group: "base",
    title: "النسخ الاحتياطي واختبار الاسترجاع",
    run: async () => {
      // آخر تشغيلة لكل (نوع، مخزن). لو الجدول لسه ما اتعملش، فحص «تحديثات هيكل البيانات» فوق هو اللي بيقول.
      // آخر تشغيلة «ناجحة» بس هي اللي بتتحسب لعمر النسخة، لكن آخر محاولة فاشلة بتغلب لو أحدث منها.
      const last = await rows<{ kind: LastRun["kind"]; store: string; status: LastRun["status"]; finished_at: string | Date; error: string | null; size_bytes: string | null }>(sql`
        SELECT DISTINCT ON (kind, store) kind, store, status, finished_at, error, size_bytes::text
        FROM backup_runs ORDER BY kind, store, finished_at DESC`);
      const okSize = await rows<{ store: string; size_bytes: string | null }>(sql`
        SELECT DISTINCT ON (store) store, size_bytes::text FROM backup_runs WHERE kind = 'backup' AND status = 'ok' ORDER BY store, finished_at DESC`);
      const sizeBy = new Map(okSize.map((r) => [r.store, r.size_bytes ? Number(r.size_bytes) : null]));
      return backupHealth(
        last.map((r) => ({ kind: r.kind, store: r.store, status: r.status, finishedAt: new Date(r.finished_at), error: r.error, sizeBytes: r.kind === "backup" ? (sizeBy.get(r.store) ?? null) : null })),
        new Date(),
      );
    },
  },

  {
    id: "outbox",
    group: "base",
    title: "الرسائل والإشعارات المعلّقة",
    run: async () => {
      // علاج ذاتي: لو في أحداث مستحقة من أكتر من 10 دقايق يبقى عامل GitHub مش شغال، فنصرّف دفعة صغيرة بنفسنا
      // (آمنة مع التشغيل المتزامن: SKIP LOCKED) قبل ما نعدّ. أي خطأ هنا مايوقفش الفحص.
      const lagging = await rows<{ n: number }>(sql`SELECT count(*)::int AS n FROM outbox_events WHERE status = 'pending' AND next_attempt_at <= now() - interval '10 minutes'`);
      if (Number(lagging[0]?.n ?? 0) > 0) await drainOutbox({ limit: 25, deadlineMs: 6_000 }).catch(() => undefined);
      const r = await rows<{ pending: number; retrying: number; dead: number; oldest_due: string | Date | null }>(sql`
        SELECT count(*) FILTER (WHERE status = 'pending')::int AS pending,
               count(*) FILTER (WHERE status = 'pending' AND attempts > 0)::int AS retrying,
               count(*) FILTER (WHERE status = 'dead')::int AS dead,
               min(next_attempt_at) FILTER (WHERE status = 'pending' AND next_attempt_at <= now()) AS oldest_due
        FROM outbox_events`);
      const x = r[0];
      const out = outboxHealth({ pending: Number(x?.pending ?? 0), retrying: Number(x?.retrying ?? 0), dead: Number(x?.dead ?? 0), oldestDueAt: x?.oldest_due ? new Date(x.oldest_due) : null }, new Date());
      // السبب الفعلي للفاشل (آخر خطأ مسجّل لكل نوع حدث) بدل رقم من غير تفسير
      if (Number(x?.dead ?? 0) > 0) {
        const why = await rows<DeadRow>(sql`
          SELECT event_type, (array_agg(last_error ORDER BY id DESC))[1] AS last_error, count(*)::int AS n
          FROM outbox_events WHERE status = 'dead' GROUP BY event_type`);
        out.examples = summarizeDead(why);
      }
      // وسبب إعادة المحاولة (آخر خطأ للأحداث اللي بتتعاد) عشان نعرف إن المشكلة في القناة مش في العامل
      if (Number(x?.retrying ?? 0) > 0) {
        const why = await rows<DeadRow>(sql`
          SELECT event_type, (array_agg(last_error ORDER BY id DESC))[1] AS last_error, count(*)::int AS n
          FROM outbox_events WHERE status = 'pending' AND attempts > 0 GROUP BY event_type`);
        out.examples = [...(out.examples ?? []), ...summarizeDead(why)].slice(0, 6);
      }
      return out;
    },
  },

  {
    id: "human_tasks",
    group: "base",
    title: "المهام المتأخرة والتصعيد",
    run: async () => {
      const r = await rows<{ overdue: number; stuck: number; oldest: number | null }>(sql`
        SELECT count(*) FILTER (WHERE due_at < now())::int AS overdue,
               count(*) FILTER (WHERE next_escalation_at < now() - interval '1 hour')::int AS stuck,
               max(extract(epoch FROM (now() - due_at)) / 3600) FILTER (WHERE due_at < now()) AS oldest
        FROM human_tasks WHERE status IN ('open', 'in_progress')`);
      const x = r[0];
      return taskHealth({ overdue: Number(x?.overdue ?? 0), stuckUnescalated: Number(x?.stuck ?? 0), oldestOverdueHours: Math.floor(Number(x?.oldest ?? 0)) });
    },
  },

  // ───────── الأمان ─────────
  {
    id: "audit_chain",
    group: "security",
    title: "سجل التدقيق (مفيش حد عدّل في التاريخ)",
    run: async () => {
      let state = emptyChainState();
      let lastId = 0;
      let total = 0;
      for (;;) {
        const batch = await db
          .select({
            id: auditEventsTable.id,
            actorUserId: auditEventsTable.actorUserId,
            actionKey: auditEventsTable.actionKey,
            resourceId: auditEventsTable.resourceId,
            createdAt: auditEventsTable.createdAt,
            prevHash: auditEventsTable.prevHash,
            recordHash: auditEventsTable.recordHash,
          })
          .from(auditEventsTable)
          .where(gt(auditEventsTable.id, lastId))
          .orderBy(asc(auditEventsTable.id))
          .limit(AUDIT_BATCH);
        if (batch.length === 0) break;
        const step = verifyAuditBatch(state, batch, { forkToleratedBefore: AUDIT_FORK_TOLERATED_BEFORE });
        state = step.state;
        total += batch.length;
        if (!step.verdict.valid) {
          return {
            status: "bad",
            message: `سلسلة سجل التدقيق انكسرت عند السجل رقم ${step.verdict.firstInvalidId} (${step.verdict.reason === "prev_mismatch" ? "سجل مش مربوط بالسجل اللي قبله: إما سجل اتحذف أو كتابتين حصلوا في نفس اللحظة" : step.verdict.reason === "hash_mismatch" ? "محتوى السجل مش مطابق لبصمته: حد عدّل فيه" : "سجل من غير بصمة بعد سجلات موقّعة"}).`,
            action: "ابعت رقم السجل ونوع الخطأ للدعم الفني. ما تمسحش حاجة، واحتفظ بنسخة من قاعدة البيانات.",
            count: 1,
          };
        }
        lastId = batch[batch.length - 1].id;
        if (batch.length < AUDIT_BATCH) break;
        if (total >= AUDIT_MAX_ROWS) return { status: "ok", message: `فحصنا أحدث ${total} سجل وكلهم سليمين (فحص جزئي لأن السجل كبير).` };
      }
      const forkNote = state.forks.length ? ` (في ${state.forks.length === 1 ? "سجل قديم متفرّع" : "سجلات قديمة متفرّعة"} رقم ${state.forks.slice(0, 5).join("، ")} من كتابة متزامنة قبل إضافة القفل، ومفيش فيه تلاعب)` : "";
      return { status: "ok", message: total ? `${total} سجل تدقيق، كلهم سليمين ومترابطين${forkNote}.` : "لسه مفيش سجلات تدقيق." };
    },
  },
  {
    id: "locked_accounts",
    group: "security",
    title: "حسابات مقفولة",
    run: async () => {
      const r = await rows<{ username: string }>(sql`SELECT username FROM system_users WHERE locked_until IS NOT NULL AND locked_until > now() ORDER BY username LIMIT 20`);
      if (!r.length) return { status: "ok", message: "مفيش حسابات موظفين مقفولة." };
      return {
        status: "warn",
        message: `${countWord(r.length, { one: "حساب موظف مقفول", two: "حسابين مقفولين", few: "حسابات مقفولة", many: "حساب مقفول" })} بسبب محاولات دخول غلط. ممكن يكون موظف نسي كلمة السر، وممكن حد بيحاول يخمّن.`,
        action: "اسأل الموظف لو هو. لو مش هو، غيّر كلمة سر الحساب من الإعدادات.",
        count: r.length,
        examples: r.map((x) => x.username),
        href: "/v2/staff/settings?tab=users",
      };
    },
  },
  {
    id: "top_no_2fa",
    group: "security",
    title: "التحقق بخطوتين للإدارة العليا",
    run: async () => {
      // اختياري: لو مش مفعّل من الإعدادات الفحص ده ما بيظهرش خالص.
      const settings = await loadSettingValues();
      if (settings["security.require_2fa_top"] !== "on") return { status: "ok", message: "", skip: true };
      const r = await rows<{ username: string }>(sql`SELECT username FROM system_users WHERE status = 'active' AND role IN ('chairman','executive_manager') AND COALESCE(totp_enabled,false) = false ORDER BY username`);
      if (!r.length) return { status: "ok", message: "كل حسابات الإدارة العليا مفعّل عليها التحقق بخطوتين." };
      return {
        status: "warn",
        message: `${countWord(r.length, { one: "حساب إدارة عليا", two: "حسابين إدارة عليا", few: "حسابات إدارة عليا", many: "حساب إدارة عليا" })} من غير تحقق بخطوتين. لو كلمة السر اتسرقت، مفيش حاجة تانية بتحمي الحساب.`,
        action: "فعّل التحقق بخطوتين من «حسابي» لكل حساب منهم. (الملاحظة دي ظاهرة لأنك مفعّل الخيار من الإعدادات ← الأمان.)",
        count: r.length,
        examples: r.map((x) => x.username),
      };
    },
  },

  // ───────── الصلاحيات ─────────
  {
    id: "unknown_roles",
    group: "access",
    title: "موظفين بدور غير معروف",
    run: async () => {
      const users = await rows<{ username: string; role: string }>(sql`SELECT username, role FROM system_users WHERE status = 'active'`);
      const bad = usersWithUnknownRole(users, USER_ROLES);
      if (!bad.length) return { status: "ok", message: `كل الموظفين النشطين (${users.length}) أدوارهم معروفة.` };
      return {
        status: "bad",
        message: `${countWord(bad.length, { one: "موظف", two: "موظفين", few: "موظفين", many: "موظف" })} دورهم مش موجود في النظام، فكل صفحاتهم هتفشل أو تتمنع عنهم.`,
        action: "افتح الإعدادات ← المستخدمين وغيّر دور كل واحد منهم لدور صحيح.",
        count: bad.length,
        examples: bad.map((u) => `${u.username} (${u.role})`),
        href: "/v2/staff/settings?tab=users",
      };
    },
  },
  {
    id: "roles_without_pages",
    group: "access",
    title: "أدوار من غير صفحات",
    run: async () => {
      const empty = rolesWithoutPages(USER_ROLES, (r) => getNavForRole(r as UserRole).flatMap((d) => d.subFunctions.flatMap((s) => s.pages)).length);
      if (!empty.length) return { status: "ok", message: "كل دور له صفحات يشتغل منها." };
      const used = await rows<{ role: string; n: number }>(sql`SELECT role, count(*)::int AS n FROM system_users WHERE status = 'active' AND role = ANY(${empty}) GROUP BY role`);
      const affected = used.reduce((a, b) => a + Number(b.n), 0);
      return {
        status: affected ? "bad" : "warn",
        message: affected ? `في ${affected} موظف نشط بدور ملوش أي صفحة في القايمة — هيدخلوا على نظام فاضي.` : "في أدوار معرّفة في النظام بس ملهاش أي صفحة (ولا حد نشط بيستخدمها دلوقتي).",
        action: "حدّد الصفحات المناسبة لكل دور من ملف الأقسام (الدعم الفني)، أو غيّر دور الموظفين.",
        count: empty.length,
        examples: empty,
      };
    },
  },
  {
    id: "nav_role_typos",
    group: "access",
    title: "صفحات مربوطة بدور مش موجود",
    run: async () => {
      const known = new Set<string>(USER_ROLES);
      const bad = new Set<string>();
      for (const d of DEPARTMENTS) {
        for (const r of d.roles) if (!known.has(r)) bad.add(`${d.id}: ${r}`);
        for (const s of d.subFunctions) {
          for (const r of s.roles) if (!known.has(r)) bad.add(`${s.id}: ${r}`);
          for (const p of s.pages) for (const r of p.roles) if (!known.has(r)) bad.add(`${p.id}: ${r}`);
        }
      }
      if (!bad.size) return { status: "ok", message: "كل أدوار الصفحات مكتوبة صح." };
      return { status: "bad", message: "في صفحات مربوطة بدور اسمه غلط، فالصفحة دي مش هتظهر لحد.", action: "صحّح اسم الدور في ملف الأقسام (الدعم الفني).", count: bad.size, examples: [...bad] };
    },
  },

  // ───────── المبيعات ─────────
  {
    id: "invoice_totals",
    group: "sales",
    title: "إجمالي الفواتير مطابق للأصناف",
    run: async () => {
      const bad = await rows<{ order_number: string; total: string; items: string }>(sql`
        SELECT so.order_number, so.total::text, COALESCE(SUM(i.total),0)::text AS items
        FROM sales_orders so
        LEFT JOIN sales_order_items i ON i.order_id = so.id
        WHERE so.status <> 'cancelled'
        GROUP BY so.id
        HAVING ABS(so.total - COALESCE(SUM(i.total),0)) > 0.01
        ORDER BY so.id DESC LIMIT 50`);
      if (!bad.length) return { status: "ok", message: "إجمالي كل فاتورة بيساوي مجموع أصنافها." };
      return {
        status: "bad",
        message: `${countWord(bad.length, { one: "فاتورة", two: "فاتورتين", few: "فواتير", many: "فاتورة" })} إجماليها مش بيساوي مجموع الأصناف. الأرقام المالية فيها هتبقى غلط.`,
        action: "افتح كل فاتورة وراجع الأسعار والكميات، وعدّلها لحد ما الإجمالي يتصحح.",
        count: bad.length,
        examples: bad.map((b) => `${b.order_number}: الإجمالي ${b.total} والأصناف ${b.items}`),
        href: "/v2/staff/sales-returns",
      };
    },
  },
  {
    id: "orphan_approvals",
    group: "sales",
    title: "فواتير منتظرة الاعتماد وعالقة",
    run: async () => {
      // 1) فاتورة «منتظرة الاعتماد» من غير طلب اعتماد معلّق (محدش هيشوفها في الصندوق).
      const orphans = await rows<{ order_number: string }>(sql`
        SELECT so.order_number FROM sales_orders so
        WHERE so.status = 'pending_approval'
          AND NOT EXISTS (SELECT 1 FROM approval_requests ar WHERE ar.resource_type = 'sales_order' AND ar.resource_id = so.id AND ar.status = 'pending')
        ORDER BY so.id DESC LIMIT 20`);
      // 2) طلب معلّق خطوته الحالية من غير سياسة نشطة أو من غير موظف نشط بدور معتمد (مستحيل يتقفل).
      const stuck = await rows<{ id: number; action_key: string; why: string }>(sql`
        SELECT ar.id, ar.action_key,
          CASE WHEN p.id IS NULL THEN 'مفيش سياسة اعتماد نشطة للخطوة' ELSE 'مفيش موظف نشط بدور معتمد للخطوة' END AS why
        FROM approval_requests ar
        LEFT JOIN approval_policies p ON p.action_key = ar.action_key AND p.sequence = ar.current_step AND p.active
        WHERE ar.status = 'pending'
          AND (p.id IS NULL OR NOT EXISTS (
            SELECT 1 FROM system_users u WHERE u.status = 'active' AND p.approver_roles ? u.role))
        ORDER BY ar.id DESC LIMIT 20`);
      const n = orphans.length + stuck.length;
      if (!n) return { status: "ok", message: "كل فاتورة منتظرة الاعتماد ليها طلب معلّق وفي حد يقدر يعتمده." };
      return {
        status: "bad",
        message: `${countWord(n, { one: "حالة", two: "حالتين", few: "حالات", many: "حالة" })} فيها اعتماد عالق: فاتورة منتظرة من غير طلب معلّق، أو طلب مفيش حد يقدر يعتمده. الفاتورة هتفضل واقفة.`,
        action: "للطلب العالق راجع «سياسات الاعتماد» في صندوق الاعتمادات. للفاتورة من غير طلب ابعت رقمها للدعم الفني.",
        count: n,
        examples: [...orphans.map((o) => `${o.order_number}: من غير طلب اعتماد معلّق`), ...stuck.map((s) => `طلب رقم ${s.id}: ${s.why}`)],
        href: "/v2/staff/approvals",
      };
    },
  },
  {
    id: "invoice_audit_gap",
    group: "sales",
    title: "فواتير جديدة من غير سجل تدقيق",
    run: async () => {
      const gap = await rows<{ order_number: string }>(sql`
        SELECT so.order_number FROM sales_orders so
        WHERE so.created_at > now() - interval '7 days' AND so.channel <> 'website'
          AND NOT EXISTS (SELECT 1 FROM audit_events ae WHERE ae.resource_type = 'sales_order' AND ae.resource_id = so.id AND ae.action_key = 'sales.create')
        ORDER BY so.id DESC LIMIT 20`);
      if (!gap.length) return { status: "ok", message: "كل فاتورة اتعملت آخر ٧ أيام ليها سجل تدقيق." };
      return {
        status: "bad",
        message: `${countWord(gap.length, { one: "فاتورة", two: "فاتورتين", few: "فواتير", many: "فاتورة" })} اتعملت من غير ما تتسجّل في سجل التدقيق. يعني التسجيل بيفشل أو بيتوقف.`,
        action: "ابعت أرقام الفواتير دي للدعم الفني مع وقت إنشائها.",
        count: gap.length,
        examples: gap.map((g) => g.order_number),
      };
    },
  },
  {
    id: "channel_mismatch",
    group: "sales",
    title: "فواتير أونلاين وأوفلاين متلخبطة",
    run: async () => {
      const bad = await rows<{ order_number: string; channel: string; role: string }>(sql`
        SELECT so.order_number, so.channel, u.role
        FROM sales_orders so JOIN system_users u ON u.id = so.created_by_id
        WHERE (u.role = 'online_seller' AND so.channel <> 'website')
           OR (u.role = 'offline_seller' AND so.channel <> 'direct')
        ORDER BY so.id DESC LIMIT 50`);
      if (!bad.length) return { status: "ok", message: "كل فاتورة بائع أونلاين/أوفلاين في قناتها الصحيحة." };
      return {
        status: "warn",
        message: `${countWord(bad.length, { one: "فاتورة", two: "فاتورتين", few: "فواتير", many: "فاتورة" })} ظاهرة في قناة غير قناة البائع اللي عملها، فهتظهر في الصفحة الغلط.`,
        action: "صحّح قناة الفاتورة من تفاصيلها.",
        count: bad.length,
        examples: bad.map((b) => `${b.order_number} (${b.channel === "website" ? "أونلاين" : "أوفلاين"}، منشئها ${b.role === "online_seller" ? "بائع أونلاين" : "بائع أوفلاين"})`),
        href: "/v2/staff/sales",
      };
    },
  },
  {
    id: "stale_drafts",
    group: "sales",
    title: "فواتير مسودة منسية",
    run: async () => {
      const n = await count(sql`SELECT count(*)::int AS n FROM sales_orders WHERE status = 'draft' AND created_at < ${days(14)}`);
      if (!n) return { status: "ok", message: "مفيش فواتير مسودة قديمة." };
      return {
        status: statusFromCount(n, { warnAt: 1, badAt: 30 }),
        message: `${countWord(n, { one: "فاتورة", two: "فاتورتين", few: "فواتير", many: "فاتورة" })} مسودة بقالها أكتر من ١٤ يوم من غير ما تتأكد أو تتلغي.`,
        action: "راجعها: أكّدها لو صحيحة، أو الغيها.",
        count: n,
        href: "/v2/staff/sales",
      };
    },
  },

  // ───────── العملاء والبوابة ─────────
  {
    id: "customers_no_owner",
    group: "customers",
    title: "عملاء من غير مسؤول مبيعات",
    run: async () => {
      const r = await rows<{ company_name: string }>(sql`SELECT company_name FROM portal_customers WHERE is_active = true AND archived_at IS NULL AND assigned_sales_user_id IS NULL ORDER BY id DESC LIMIT 50`);
      if (!r.length) return { status: "ok", message: "كل عميل نشط ليه مسؤول مبيعات." };
      return {
        status: "warn",
        message: `${countWord(r.length, { one: "شركة", two: "شركتين", few: "شركات", many: "شركة" })} نشطة ملهاش مسؤول مبيعات، فمحدش متابع طلباتها ورسايلها.`,
        action: "افتح الشركة وحدّد المسؤول من تبويب الفريق.",
        count: r.length,
        examples: r.map((x) => x.company_name),
        href: "/v2/admin/portal-customers",
      };
    },
  },
  {
    id: "applications_waiting",
    group: "customers",
    title: "طلبات انضمام مستنية رد",
    run: async () => {
      const n = await count(sql`SELECT count(*)::int AS n FROM portal_applications WHERE status = 'pending' AND created_at < ${days(3)}`);
      if (!n) return { status: "ok", message: "مفيش طلبات انضمام متأخرة." };
      return { status: statusFromCount(n, { warnAt: 1, badAt: 10 }), message: `${countWord(n, { one: "طلب انضمام", two: "طلبي انضمام", few: "طلبات انضمام", many: "طلب انضمام" })} بقالهم أكتر من ٣ أيام من غير رد. العميل مستني.`, action: "افتح الطلبات ووافق أو ارفض.", count: n, href: "/v2/admin/portal-applications" };
    },
  },
  {
    id: "activation_waiting",
    group: "customers",
    title: "طلبات تفعيل مستنية رد",
    run: async () => {
      const n = await count(sql`SELECT count(*)::int AS n FROM portal_activation_requests WHERE status = 'pending' AND created_at < ${days(3)}`);
      if (!n) return { status: "ok", message: "مفيش طلبات تفعيل متأخرة." };
      return { status: statusFromCount(n, { warnAt: 1, badAt: 10 }), message: `${countWord(n, { one: "طلب تفعيل", two: "طلبي تفعيل", few: "طلبات تفعيل", many: "طلب تفعيل" })} بقالهم أكتر من ٣ أيام من غير رد.`, action: "افتح الطلبات وراجعها.", count: n, href: "/v2/admin/portal-activation-requests" };
    },
  },
  {
    id: "chat_waiting",
    group: "customers",
    title: "عملاء مستنيين رد في الشات",
    run: async () => {
      const n = await count(sql`SELECT count(*)::int AS n FROM chat_conversations WHERE status = 'open' AND awaiting_staff_since IS NOT NULL AND awaiting_staff_since < now() - interval '1 day'`);
      if (!n) return { status: "ok", message: "مفيش عميل مستني رد في الشات أكتر من يوم." };
      return { status: statusFromCount(n, { warnAt: 1, badAt: 5 }), message: `${countWord(n, { one: "عميل", two: "عميلين", few: "عملاء", many: "عميل" })} كتبوا في الشات ومستنيين رد بقاله أكتر من يوم.`, action: "افتح الشات ورد عليهم.", count: n, href: "/v2/admin/portal-chat" };
    },
  },
  {
    id: "messages_failed",
    group: "customers",
    title: "رسائل ما وصلتش للعملاء",
    run: async () => {
      // الفشل اللي اتعوّض بقناة تانية (SMS فشل والإيميل وصل في نفس الدقايق) مش مشكلة: العميل استلم الكود.
      const failed = await rows<FailureRow>(sql`
        SELECT f.channel, f.error_code, count(*)::int AS n FROM portal_outbox f
        WHERE f.status = 'failed' AND f.created_at > now() - interval '1 day'
          AND NOT EXISTS (
            SELECT 1 FROM portal_outbox s
            WHERE s.status = 'sent' AND s.purpose = f.purpose
              AND s.user_id IS NOT DISTINCT FROM f.user_id AND s.company_id IS NOT DISTINCT FROM f.company_id
              AND s.created_at >= f.created_at AND s.created_at <= f.created_at + interval '10 minutes')
        GROUP BY f.channel, f.error_code`);
      const n = failed.reduce((a, r) => a + Number(r.n || 0), 0);
      if (!n) return { status: "ok", message: "كل الرسائل (كود التفعيل والإشعارات) وصلت للعملاء آخر ٢٤ ساعة." };
      const examples = summarizeFailures(failed);
      const hint = configHint({ sms: getChannelAdapter("sms").isConfigured(), email: getChannelAdapter("email").isConfigured() });
      if (hint) examples.unshift(hint);
      return {
        examples,
        status: statusFromCount(n, { warnAt: 1, badAt: 10 }),
        message: `${countWord(n, { one: "رسالة", two: "رسالتين", few: "رسائل", many: "رسالة" })} للعملاء فشل إرسالها آخر ٢٤ ساعة (كود تفعيل أو إشعار). العميل ممكن يكون مستني كود ومش جاي.`,
        action: suggestAction(failed) ?? "راجع إعدادات قنوات الإرسال (SMS/واتساب/إيميل) في إعدادات البوابة، وأعد إرسال الكود للعملاء المتأثرين.",
        count: n,
        href: "/v2/admin/portal-customers/settings",
      };
    },
  },

  // ───────── المخزون ─────────
  {
    id: "negative_stock",
    group: "stock",
    title: "كميات مخزون بالسالب",
    run: async () => {
      const r = await rows<{ name: string; qty: string }>(sql`SELECT name, qty::text FROM inventory_items WHERE qty < 0 ORDER BY qty LIMIT 50`);
      if (!r.length) return { status: "ok", message: "مفيش صنف كميته بالسالب." };
      return { status: "bad", message: `${countWord(r.length, { one: "صنف", two: "صنفين", few: "أصناف", many: "صنف" })} كميته بالسالب، ودي معناها إن حركة صرف اتسجلت أكتر من الموجود.`, action: "راجع حركات المخزون للصنف وصحّح الكمية بجرد فعلي.", count: r.length, examples: r.map((x) => `${x.name}: ${x.qty}`), href: "/v2/staff/stock" };
    },
  },
  {
    id: "wip_category_mismatch",
    group: "stock",
    title: "منتج وسيط مربوط بصنف مخزون فئته مش «وسيط»",
    run: async () => {
      const r = await rows<{ name: string; category: string; qty: string }>(sql`
        SELECT f.name, i.category, i.qty::text AS qty
        FROM foundation_items f JOIN inventory_items i ON i.foundation_item_id = f.id
        WHERE f.item_type = 'wip' AND i.category <> 'wip' ORDER BY f.name LIMIT 50`);
      if (!r.length) return { status: "ok", message: "كل المنتجات الوسيطة مربوطة بأصناف فئتها «وسيط»." };
      return {
        status: "warn",
        message: `${countWord(r.length, { one: "منتج وسيط", two: "منتجين وسيطين", few: "منتجات وسيطة", many: "منتج وسيط" })} رصيده بيتحسب في مخزن غير «تحت التشغيل».`,
        action: "صحّح فئة صنف المخزون لـ«وسيط» من شاشة المخزون (لو الرصيد صفر هيتصلح تلقائي عند أول أمر).",
        count: r.length,
        examples: r.map((x) => `${x.name}: الفئة ${x.category}، الرصيد ${x.qty}`),
        href: "/v2/staff/stock",
      };
    },
  },
  {
    id: "wip_order_kind_mismatch",
    group: "stock",
    title: "أمر إنتاج نوعه مش متطابق مع نوع منتجه (وسيط/تام)",
    run: async () => {
      const r = await rows<{ order_number: string; kind: string; item_type: string | null }>(sql`
        SELECT o.order_number, o.order_kind AS kind, f.item_type
        FROM production_workflow_orders o
        LEFT JOIN bom_recipes r ON r.id = o.bom_recipe_id
        LEFT JOIN foundation_items f ON f.id = r.foundation_item_id
        WHERE o.workflow_status <> 'cancelled'
          AND ((o.order_kind = 'internal_wip' AND f.item_type IS DISTINCT FROM 'wip')
            OR (o.order_kind = 'customer' AND f.item_type = 'wip'))
        ORDER BY o.id DESC LIMIT 50`);
      if (!r.length) return { status: "ok", message: "كل أوامر الإنتاج نوعها متطابق مع نوع منتجها." };
      return {
        status: "bad",
        message: `${countWord(r.length, { one: "أمر", two: "أمرين", few: "أوامر", many: "أمر" })} نوعه مش متطابق مع منتجه: وسيط داخلي على منتج تام، أو أمر عميل على منتج وسيط.`,
        action: "الغي الأمر وأعد إنشاءه من التبويب الصحيح (إنتاج الوسيط للوسيط، أوامر الإنتاج للتام)، عشان ناتجه ما يدخلش مخزن غلط.",
        count: r.length,
        examples: r.map((x) => `${x.order_number}: ${x.kind === "internal_wip" ? "داخلي على منتج غير وسيط" : "عميل على منتج وسيط"}`),
        href: "/v2/staff/production?tab=orders",
      };
    },
  },
  {
    id: "cancelled_deduction_not_reversed",
    group: "stock",
    title: "أمر ملغي اتخصم له خامات ومتردّتش",
    run: async () => {
      const r = await rows<{ order_number: string; net: string }>(sql`
        SELECT o.order_number,
               SUM(CASE WHEN m.movement_type = 'out' THEN m.qty ELSE -m.qty END)::text AS net
        FROM production_workflow_orders o
        JOIN stock_movements m ON m.reference_type = 'production' AND m.reference_id = o.id
        WHERE o.workflow_status = 'cancelled'
        GROUP BY o.id, o.order_number
        HAVING SUM(CASE WHEN m.movement_type = 'out' THEN m.qty ELSE -m.qty END) > 0
        ORDER BY o.id DESC LIMIT 50`);
      if (!r.length) return { status: "ok", message: "كل الأوامر الملغية خاماتها اترجعت أو ماتخصمتش." };
      return {
        status: "bad",
        message: `${countWord(r.length, { one: "أمر ملغي", two: "أمرين ملغيين", few: "أوامر ملغية", many: "أمر ملغي" })} خاماته اتخصمت ومارجعتش للمخزن (يعني رصيد المخزن أقل من الحقيقي).`,
        action: "راجع كل أمر: لو الخامة لسه موجودة فعليًا أضفها بتسوية، ولو اتستهلكت فعلًا سجّلها هالك.",
        count: r.length,
        examples: r.map((x) => `${x.order_number}: صافي المخصوم ${x.net}`),
        href: "/v2/staff/production?tab=orders",
      };
    },
  },
  {
    id: "delivered_without_stock_in",
    group: "stock",
    title: "أمر اتسلّم للمخزن من غير ما الناتج يدخل المخزون",
    run: async () => {
      const r = await rows<{ order_number: string }>(sql`
        SELECT o.order_number
        FROM production_workflow_orders o
        WHERE o.workflow_status = 'delivered_warehouse'
          AND o.pending_delivery_add_to_inventory = true
          AND NOT EXISTS (
            SELECT 1 FROM stock_movements m
            WHERE m.reference_type = 'production' AND m.reference_id = o.id AND m.movement_type = 'in')
        ORDER BY o.id DESC LIMIT 50`);
      if (!r.length) return { status: "ok", message: "كل أمر اتسلّم للمخزن ناتجه دخل المخزون." };
      return {
        status: "bad",
        message: `${countWord(r.length, { one: "أمر", two: "أمرين", few: "أوامر", many: "أمر" })} اتعلّم «مُسلَّم للمخزن» من غير حركة دخول للناتج.`,
        action: "أضف الناتج للمخزون بحركة دخول يدوية مربوطة بالأمر، وبلّغ المسؤول عشان يتأكد إن التسليم اتأكد من مساره الرسمي.",
        count: r.length,
        examples: r.map((x) => x.order_number),
        href: "/v2/staff/production?tab=orders",
      };
    },
  },
  {
    id: "customer_cancelled_to_customer",
    group: "stock",
    title: "أمر ملغي من العميل اتسلّم لعميل بدل المخزن",
    run: async () => {
      const r = await rows<{ order_number: string }>(sql`
        SELECT o.order_number FROM production_workflow_orders o
        WHERE o.customer_cancelled_at IS NOT NULL
          AND (o.delivery_type = 'customer' OR o.workflow_status IN ('delivery_pending_customer', 'delivered_customer'))
        ORDER BY o.id DESC LIMIT 50`);
      if (!r.length) return { status: "ok", message: "كل أمر ملغي من العميل ناتجه رايح للمخزن." };
      return {
        status: "bad",
        message: `${countWord(r.length, { one: "أمر", two: "أمرين", few: "أوامر", many: "أمر" })} ملغي من العميل ومع كده متسلّم أو متجهّز للتسليم لعميل.`,
        action: "الناتج المفروض يدخل المخزن حر. راجع الأمر وصحّح مسار التسليم.",
        count: r.length,
        examples: r.map((x) => x.order_number),
        href: "/v2/staff/production?tab=orders",
      };
    },
  },
  {
    id: "customer_cancelled_invoice_live",
    group: "stock",
    title: "فاتورة أمر بيع كل أسطره ملغية من العميل لسه شغالة",
    run: async () => {
      const r = await rows<{ invoice_number: string }>(sql`
        SELECT i.invoice_number FROM sales_invoices i
        WHERE NOT EXISTS (SELECT 1 FROM sales_invoice_cancellations c WHERE c.invoice_id = i.id)
          AND EXISTS (SELECT 1 FROM production_workflow_orders o WHERE o.sales_order_id = i.order_id AND o.customer_cancelled_at IS NOT NULL)
          AND NOT EXISTS (SELECT 1 FROM production_workflow_orders o WHERE o.sales_order_id = i.order_id AND o.workflow_status <> 'cancelled' AND o.customer_cancelled_at IS NULL)
        ORDER BY i.id DESC LIMIT 50`);
      if (!r.length) return { status: "ok", message: "مفيش فاتورة شغالة وكل أسطرها ملغية من العميل." };
      return {
        status: "warn",
        message: `${countWord(r.length, { one: "فاتورة", two: "فاتورتين", few: "فواتير", many: "فاتورة" })} كل أسطرها ملغية من العميل ولسه مش متلغية.`,
        action: "سجّل إلغاء الفاتورة (سجل عكسي) أو راجع إن الإلغاء اتسجّل صح.",
        count: r.length,
        examples: r.map((x) => x.invoice_number),
        href: "/v2/staff/sales",
      };
    },
  },
  {
    id: "bom_cycle_detected",
    group: "stock",
    title: "دورة في قوائم المواد (وسيط بيدخل في نفسه)",
    run: async () => {
      const { graph, recipes } = await loadBomGraph();
      const cycle = findCycle(graph);
      if (!cycle) return { status: "ok", message: "مفيش دورة في قوائم المواد." };
      return {
        status: "bad",
        message: "في دورة في قوائم المواد: وسيط بيستهلك نفسه مباشرة أو من خلال وسيط تاني.",
        action: "شيل المكوّن اللي بيقفل الدورة من إحدى الوصفات دي.",
        count: cycle.length - 1,
        examples: cycle.slice(0, 5).map((id) => recipes.get(id)?.name ?? String(id)),
        href: "/v2/staff/engineering",
      };
    },
  },
  {
    id: "bom_wip_without_recipe",
    group: "stock",
    title: "مكوّن وسيط في وصفة وملوش وصفة تصنيع",
    run: async () => {
      const { recipes } = await loadBomGraph();
      const names: string[] = [];
      for (const r of recipes.values()) for (const l of r.lines) if (l.isWip && l.childRecipeId === null) names.push(`${r.name} ← ${l.name}`);
      if (!names.length) return { status: "ok", message: "كل مكوّن وسيط ليه وصفة." };
      return {
        status: "warn",
        message: `${names.length} مكوّن وسيط مالوش وصفة، فالشجرة مش هتنزل تحته لحد الخام وتكلفته ناقصة.`,
        action: "اعمل وصفة للمنتج الوسيط ده من شاشة الوصفات.",
        count: names.length,
        examples: names.slice(0, 5),
        href: "/v2/staff/engineering",
      };
    },
  },
  {
    id: "wip_child_parent_cancelled",
    group: "stock",
    title: "أمر وسيط شغّال والأمر اللي طلبه اتلغى",
    run: async () => {
      // ADR 0072: الوسيط اتعمل عشان أمر (عميل أو أعلى) واتلغى. مش لازم يتلغي (ممكن يفيد المخزن)، بس لازم حد يقرر.
      const r = await rows<{ order_number: string; parent_number: string }>(sql`
        SELECT c.order_number, p.order_number AS parent_number
        FROM production_workflow_orders c
        JOIN production_workflow_orders p ON p.id = c.parent_order_id
        WHERE p.workflow_status = 'cancelled'
          AND c.workflow_status NOT IN ('delivered_warehouse','delivered_customer','cancelled','closed','corrected')
        ORDER BY c.created_at DESC LIMIT 50`);
      if (!r.length) return { status: "ok", message: "مفيش أمر وسيط شغّال لأمر اتلغى." };
      return {
        status: "warn",
        message: `${r.length} أمر وسيط لسه شغّال والأمر اللي اتعمل عشانه اتلغى.`,
        action: "قرر لكل واحد: كمّله (الناتج يدخل مخزن تحت التشغيل ويفيد أوامر تانية) أو الغيه قبل ما تتصرف له خامات.",
        count: r.length,
        examples: r.slice(0, 5).map((x) => `${x.order_number} (للأمر الملغي ${x.parent_number})`),
        href: "/v2/staff/production?tab=wip",
      };
    },
  },
  {
    id: "completed_without_batch",
    group: "stock",
    title: "أمر إنتاج مكتمل من غير دفعة مقفولة",
    run: async () => {
      // ADR 0073: من w50 الاكتمال بيتطلب دفعة مقفولة. الأوامر القديمة (قبل البوابة) محتاجة دفعة تسجّل اللي اتنتج فعلًا.
      const r = await rows<{ order_number: string }>(sql`
        SELECT o.order_number
        FROM production_workflow_orders o
        WHERE o.workflow_status IN ('completed','delivery_pending_warehouse','delivery_pending_customer')
          AND NOT EXISTS (SELECT 1 FROM production_batches b WHERE b.workflow_order_id = o.id AND b.status = 'completed')
        ORDER BY o.created_at DESC LIMIT 50`);
      if (!r.length) return { status: "ok", message: "كل الأوامر المكتملة ليها دفعة مقفولة." };
      return {
        status: "warn",
        message: `${r.length} أمر مكتمل أو في التسليم من غير دفعة مقفولة — الكمية الفعلية والتكلفة مش متسجلة ليهم.`,
        action: "سجّل دفعة للأمر بالكمية اللي اتنتجت فعلًا وأقفلها، عشان الاستلام يتقارن بالمقبول.",
        count: r.length,
        examples: r.slice(0, 5).map((x) => x.order_number),
        href: "/v2/staff/production?tab=orders",
      };
    },
  },
  {
    id: "inventory_foundation_drift",
    group: "stock",
    title: "صنف مخزن مختلف عن «البيانات الأساسية» (اسم/وحدة/حد أدنى)",
    run: async () => {
      // ADR 0078: الصنف المربوط بيتحدد من البيانات الأساسية بس؛ أي اختلاف يبقى غالبًا من بيانات قديمة أو تعديل خارج السيستم
      const bad = await rows<{ code: string; name: string; what: string }>(sql`
        SELECT f.code, f.name,
               concat_ws('، ',
                 CASE WHEN i.name IS DISTINCT FROM f.name THEN 'الاسم' END,
                 CASE WHEN i.unit IS DISTINCT FROM f.base_unit THEN 'الوحدة' END,
                 CASE WHEN f.min_stock ~ '^\d+(\.\d{1,3})?$' AND i.min_qty IS DISTINCT FROM f.min_stock::numeric THEN 'الحد الأدنى' END) AS what
        FROM inventory_items i JOIN foundation_items f ON f.id = i.foundation_item_id
        WHERE i.name IS DISTINCT FROM f.name OR i.unit IS DISTINCT FROM f.base_unit
           OR (f.min_stock ~ '^\d+(\.\d{1,3})?$' AND i.min_qty IS DISTINCT FROM f.min_stock::numeric)
        ORDER BY f.code LIMIT 200`);
      if (!bad.length) return { status: "ok", message: "كل أصناف المخزن المربوطة مطابقة للبيانات الأساسية." };
      return {
        status: "warn",
        message: `${bad.length} صنف مخزن مختلف عن البيانات الأساسية.`,
        action: "عدّل الصنف من «البيانات الأساسية» (أي تعديل بيتنقل للمخزن)، ولو في رصيد على الصنف صفّره الأول عشان الوحدة تتطابق.",
        count: bad.length,
        examples: bad.slice(0, 5).map((r) => `${r.code} ${r.name} (${r.what})`),
        href: "/v2/staff/foundation",
      };
    },
  },
  {
    id: "recipe_line_unit_unresolved",
    group: "stock",
    title: "سطر وصفة وحدته مالهاش تحويل لوحدة المخزون",
    run: async () => {
      // ADR 0075: السطر ده خاماته بتتحسب ناقصة (مفيش تحويل) ومينفعش يتصرف. غالبًا التحويل اتوقف أو اتمسح، أو الوحدة كانت نص حر قديم.
      const lines = await rows<{ recipe_id: number; product_name: string; material_name: string; unit: string; inventory_item_id: number }>(sql`
        SELECT i.recipe_id, r.product_name, i.material_name, i.unit, i.inventory_item_id
        FROM bom_recipe_items i
        JOIN bom_recipes r ON r.id = i.recipe_id AND r.is_active
        WHERE i.inventory_item_id IS NOT NULL
        ORDER BY i.recipe_id, i.id LIMIT 2000`);
      const ctxs = await loadUnitContexts(db, lines.map((l) => l.inventory_item_id));
      const bad = lines.filter((l) => !lineToStock(ctxs, l.inventory_item_id, l.unit, "1").ok);
      if (!bad.length) return { status: "ok", message: "كل سطور الوصفات الفعّالة وحداتها ليها تحويل لوحدة المخزون." };
      return {
        status: "warn",
        message: `${bad.length} سطر وصفة وحدته مالهاش تحويل لوحدة المخزون، فخاماته بتتعلّم ناقصة.`,
        action: "اختار وحدة من وحدات الصنف في الوصفة، أو ضيف/فعّل التحويل من البيانات الأساسية (التحويلات).",
        count: bad.length,
        examples: bad.slice(0, 5).map((l) => `${l.product_name} ← ${l.material_name} (${l.unit})`),
        href: "/v2/staff/engineering",
      };
    },
  },
  {
    id: "batch_rework_stale",
    group: "stock",
    title: "دفعة إنتاج فيها إعادة تشغيل معلّقة بقالها أكتر من يومين",
    run: async () => {
      // ADR 0082: إعادة التشغيل لازم تتحسم (مقبول/هالك) قبل قفل الدفعة؛ المعلّقة بتمنع القفل ومعاها الأمر مايكتملش
      const r = await rows<{ batch_number: string; rework_qty: string }>(sql`
        SELECT batch_number, rework_qty::text FROM production_batches
        WHERE status <> 'completed' AND rework_qty > 0 AND created_at < now() - interval '2 days'
        ORDER BY created_at LIMIT 200`);
      if (!r.length) return { status: "ok", message: "مفيش دفعات فيها إعادة تشغيل معلّقة من أكتر من يومين." };
      return {
        status: "warn",
        message: `${r.length} دفعة فيها إعادة تشغيل لسه ماتحسمتش.`,
        action: "افتح الدفعة في «التنفيذ» واضغط «حسم إعادة التشغيل» وحدد المقبول والهالك.",
        count: r.length,
        examples: r.slice(0, 5).map((x) => `${x.batch_number} (${Number(x.rework_qty)})`),
        href: "/v2/staff/production?tab=execution",
      };
    },
  },
  {
    id: "orders_length_missing",
    group: "stock",
    title: "أمر إنتاج شغّال لوصفة فيها مكوّن بالمتر ومن غير طول",
    run: async () => {
      // ADR 0071: الأمر ده خاماته بتتحسب ناقصة واستلامه بيترفض. غالبًا الوصفة اتضاف لها مكوّن بالمتر بعد إنشاء الأمر.
      const r = await rows<{ order_number: string }>(sql`
        SELECT o.order_number
        FROM production_workflow_orders o
        WHERE o.length_m IS NULL
          AND o.workflow_status NOT IN ('completed','delivered_customer','delivered_warehouse','cancelled')
          AND EXISTS (SELECT 1 FROM bom_recipe_items i WHERE i.recipe_id = o.bom_recipe_id AND i.qty_per_meter > 0)
        ORDER BY o.created_at DESC LIMIT 50`);
      if (!r.length) return { status: "ok", message: "كل أمر شغّال لوصفة بالمتر ليه طول." };
      return {
        status: "warn",
        message: `${r.length} أمر شغّال من غير طول لوصفة فيها مكوّن بالمتر، فخاماته ناقصة ومش هيتسلّم للمخزن.`,
        action: "افتح الأمر وحدد الطول (قبل استلام المدير).",
        count: r.length,
        examples: r.slice(0, 5).map((x) => x.order_number),
        href: "/v2/staff/production",
      };
    },
  },
  {
    id: "orders_frozen_cost_unavailable",
    group: "stock",
    title: "أمر اتجمّدت له لقطة من غير تكلفة (شجرة ناقصة أو مقطوعة)",
    run: async () => {
      const r = await rows<{ order_number: string }>(sql`
        SELECT order_number
        FROM production_workflow_orders
        WHERE frozen_cost_piasters IS NULL
          AND bom_snapshot -> 'frozenExplosion' IS NOT NULL
          AND workflow_status NOT IN ('completed','delivered_customer','delivered_warehouse','cancelled')
        ORDER BY created_at DESC LIMIT 50`);
      if (!r.length) return { status: "ok", message: "كل أمر شغّال ليه تكلفة مجمّدة." };
      return {
        status: "warn",
        message: `${r.length} أمر شغّال من غير تكلفة مجمّدة لأن شجرة وصفته كانت ناقصة أو مقطوعة وقت الإنشاء.`,
        action: "راجع شجرة الوصفة (وسيط من غير وصفة، عمق زيادة، ناتج صفر) وصلّحها.",
        count: r.length,
        examples: r.slice(0, 5).map((x) => x.order_number),
        href: "/v2/staff/engineering",
      };
    },
  },
  {
    id: "produced_without_deduction",
    group: "stock",
    title: "أمر دخل الإنتاج من غير أي خصم خامات",
    run: async () => {
      const r = await rows<{ order_number: string }>(sql`
        SELECT o.order_number
        FROM production_workflow_orders o
        WHERE o.workflow_status IN ('in_production','quality_check','partially_completed','completed','delivery_pending_customer','delivery_pending_warehouse','delivered_customer','delivered_warehouse')
          AND o.bom_recipe_id IS NOT NULL
          AND EXISTS (SELECT 1 FROM bom_recipe_items i WHERE i.recipe_id = o.bom_recipe_id)
          AND NOT EXISTS (
            SELECT 1 FROM stock_movements m
            WHERE m.reference_type = 'production' AND m.reference_id = o.id AND m.movement_type = 'out')
        ORDER BY o.id DESC LIMIT 50`);
      if (!r.length) return { status: "ok", message: "كل أمر في الإنتاج أو بعده اتخصمت له خامات." };
      return {
        status: "warn",
        message: `${countWord(r.length, { one: "أمر", two: "أمرين", few: "أوامر", many: "أمر" })} وصل مرحلة الإنتاج أو بعدها ومفيش ليه ولا خصم خامات (ممكن يكون اتعدّى اعتماد المواد).`,
        action: "افتح كل أمر وراجع اعتماد المواد. لو الخامات اتصرفت فعلًا سجّل الصرف يدويًا.",
        count: r.length,
        examples: r.map((x) => x.order_number),
        href: "/v2/staff/production?tab=orders",
      };
    },
  },
  {
    id: "over_reserved",
    group: "stock",
    title: "محجوز أكتر من الموجود",
    run: async () => {
      const r = await rows<{ name: string; qty: string; reserved_qty: string }>(sql`SELECT name, qty::text, reserved_qty::text FROM inventory_items WHERE reserved_qty > qty AND qty >= 0 ORDER BY id DESC LIMIT 50`);
      if (!r.length) return { status: "ok", message: "مفيش صنف محجوز منه أكتر من الموجود." };
      return { status: "warn", message: `${countWord(r.length, { one: "صنف", two: "صنفين", few: "أصناف", many: "صنف" })} محجوز منه أكتر من الكمية الفعلية، فأوامر هتتعطّل أو تتأخر.`, action: "راجع الحجوزات القديمة وفك اللي مالوش لازمة، أو وفّر الكمية.", count: r.length, examples: r.map((x) => `${x.name}: موجود ${x.qty}، محجوز ${x.reserved_qty}`), href: "/v2/staff/stock" };
    },
  },

  {
    id: "stock_balance_mismatch",
    group: "stock",
    title: "إجمالي الصنف مختلف عن مجموع أرصدة المخازن",
    run: async () => {
      const r = await rows<{ name: string; qty: string; bq: string }>(sql`
        SELECT i.name, i.qty::text, COALESCE(b.q, 0)::text AS bq FROM inventory_items i
        LEFT JOIN (SELECT item_id, sum(qty) q, sum(reserved_qty) r, sum(quarantine_qty) k FROM stock_balances GROUP BY item_id) b ON b.item_id = i.id
        WHERE i.qty <> COALESCE(b.q, 0) OR i.reserved_qty <> COALESCE(b.r, 0) OR i.quarantine_qty <> COALESCE(b.k, 0)
        ORDER BY i.id DESC LIMIT 50`);
      if (!r.length) return { status: "ok", message: "إجمالي كل صنف = مجموع أرصدته في المخازن." };
      return { status: "bad", message: `${countWord(r.length, { one: "صنف", two: "صنفين", few: "أصناف", many: "صنف" })} إجماليه مش مساوي لمجموع أرصدته في المخازن، وده معناه إن حد عدّل الرصيد من برّه النظام.`, action: "بلّغ المهندس يراجع الصنف قبل ما تكمل حركات عليه.", count: r.length, examples: r.map((x) => `${x.name}: إجمالي ${x.qty}، مجموع المخازن ${x.bq}`), href: "/v2/staff/stock" };
    },
  },
  {
    id: "transfers_stuck",
    group: "stock",
    title: "تحويلات بين المخازن مستنية الاستلام",
    run: async () => {
      const r = await rows<{ number: string | null; from_name: string; to_name: string; hours: number }>(sql`
        SELECT t.number, f.name AS from_name, w.name AS to_name, floor(extract(epoch FROM (now() - t.created_at)) / 3600)::int AS hours
        FROM warehouse_transfers t
        JOIN warehouses f ON f.id = t.from_warehouse_id JOIN warehouses w ON w.id = t.to_warehouse_id
        WHERE t.status = 'sent' AND t.created_at < now() - make_interval(hours => ${TRANSFER_STUCK_HOURS})
        ORDER BY t.created_at LIMIT 50`);
      if (!r.length) return { status: "ok", message: "مفيش تحويل بين المخازن متأخر عن الاستلام." };
      return {
        status: "warn",
        message: `${countWord(r.length, { one: "تحويل", two: "تحويلين", few: "تحويلات", many: "تحويل" })} مستني الاستلام من أكتر من ${TRANSFER_STUCK_HOURS} ساعة، والكمية طالعة من مخزن المرسل ومالهاش مكان لحد ما حد يأكّد.`,
        action: "كلّم أمين المخزن المستلم يأكّد الاستلام أو يرفض، أو خلّي المرسل يلغي التحويل.",
        count: r.length,
        examples: r.map((x) => `${x.number ?? "—"}: ${x.from_name} ← ${x.to_name} (من ${x.hours} ساعة)`),
        href: "/v2/staff/warehouse-transfers",
      };
    },
  },

  {
    id: "stock_counts_stale",
    group: "stock",
    title: "جرد مفتوح أو مستني اعتماد من فترة",
    run: async () => {
      const r = await rows<{ number: string | null; status: string; wh: string; days: number }>(sql`
        SELECT c.number, c.status, w.name AS wh, floor(extract(epoch FROM (now() - COALESCE(c.submitted_at, c.created_at))) / 86400)::int AS days
        FROM stock_counts c JOIN warehouses w ON w.id = c.warehouse_id
        WHERE c.status IN ('open', 'submitted') AND COALESCE(c.submitted_at, c.created_at) < now() - make_interval(days => ${COUNT_STALE_DAYS})
        ORDER BY COALESCE(c.submitted_at, c.created_at) LIMIT 50`);
      if (!r.length) return { status: "ok", message: "مفيش جرد متأخر." };
      return {
        status: "warn",
        message: `${countWord(r.length, { one: "جرد", two: "جردين", few: "جرد", many: "جرد" })} مفتوح أو مستني اعتماد من أكتر من ${COUNT_STALE_DAYS} أيام. وأي جرد مفتوح بيمنع بدء جرد جديد على نفس المخزن.`,
        action: "كمّل العدّ وسلّمه، أو اعتمد/ارفض الجرد المستني، أو الغيه لو مش مطلوب.",
        count: r.length,
        examples: r.map((x) => `${x.number ?? "—"}: ${x.wh} (${x.status === "open" ? "جاري العدّ" : "مستني الاعتماد"} من ${x.days} يوم)`),
        href: "/v2/staff/stock-counts",
      };
    },
  },

  {
    id: "ops_transfers_stale",
    group: "stock",
    title: "تحويلات خامات التشغيل مستنية الاستلام من فترة",
    run: async () => {
      // W5: خامات اتجهزت للإنتاج ولسه ماتستلمتش، يعني الأمر واقف أو الرصيد معلّق
      const r = await rows<{ id: number; days: number }>(sql`
        SELECT id, floor(extract(epoch FROM (now() - prepared_at)) / 86400)::int AS days
        FROM operation_transfers
        WHERE status = 'pending' AND direction IN ('warehouse_to_operations', 'operations_to_warehouse')
          AND prepared_at < now() - make_interval(days => ${OPS_TRANSFER_STALE_DAYS})
        ORDER BY prepared_at LIMIT 50`);
      if (!r.length) return { status: "ok", message: "مفيش تحويل خامات للتشغيل متأخر في الاستلام." };
      return {
        status: "warn",
        message: `${countWord(r.length, { one: "تحويل", two: "تحويلين", few: "تحويلات", many: "تحويل" })} خامات للتشغيل مستني الاستلام من أكتر من ${OPS_TRANSFER_STALE_DAYS} يوم.`,
        action: "افتح التحويلات في التشغيل واستلمها، أو راجع ليه الأمر واقف.",
        count: r.length,
        examples: r.map((x) => `تحويل رقم ${x.id}: من ${x.days} يوم`),
        href: "/v2/staff/operations",
      };
    },
  },
  {
    id: "cartons_packed_stale",
    group: "stock",
    title: "كراتين معبّأة ولسه مستلمتش في المخزن",
    run: async () => {
      // T5-A: كرتونة اتطبع لها استيكر ولسه ماتمسحتش في المخزن يعني بضاعة في الأرض أو استيكر ضايع
      const r = await rows<{ code: string; days: number }>(sql`
        SELECT carton_code AS code, floor(extract(epoch FROM (now() - packed_at)) / 86400)::int AS days
        FROM production_cartons
        WHERE status = 'packed' AND packed_at < now() - make_interval(days => ${CARTON_STALE_DAYS})
        ORDER BY packed_at LIMIT 50`);
      if (!r.length) return { status: "ok", message: "مفيش كراتين معبّأة متأخرة في الاستلام." };
      return {
        status: "warn",
        message: `${countWord(r.length, { one: "كرتونة", two: "كرتونتين", few: "كراتين", many: "كرتونة" })} معبّأة ولسه ما اتمسحتش في المخزن من أكتر من ${CARTON_STALE_DAYS} أيام.`,
        action: "اتأكد إن الكرتونة وصلت المخزن وامسحها، أو الغيها لو التعبئة كانت غلط.",
        count: r.length,
        examples: r.map((x) => `${x.code}: من ${x.days} يوم`),
        href: "/v2/staff/carton-receive",
      };
    },
  },
  {
    id: "ops_transfer_wrong_source",
    group: "stock",
    title: "تحويل خامات مخزنه مش من نوع مصدر الصنف",
    run: async () => {
      // قرار Q1=أ: الخامة من مخزن الخامات، والمنتج الوسيط من تحت التشغيل
      const r = await rows<{ id: number; name: string | null; kind: string }>(sql`
        SELECT t.id, i.name, w.kind
        FROM operation_transfers t
        JOIN warehouses w ON w.id = t.warehouse_id
        LEFT JOIN inventory_items i ON i.id = t.inventory_item_id
        WHERE w.kind <> CASE coalesce(i.category, 'raw_material') WHEN 'wip' THEN 'wip' WHEN 'finished_good' THEN 'finished' ELSE 'raw' END
        ORDER BY t.id DESC LIMIT 50`);
      if (!r.length) return { status: "ok", message: "كل تحويلات الخامات من مخزن بنوع مصدر صنفها." };
      return {
        status: "bad",
        message: `${countWord(r.length, { one: "تحويل", two: "تحويلين", few: "تحويلات", many: "تحويل" })} مخزنه مش من نوع مصدر الصنف.`,
        action: "بلّغ المهندس يراجع التحويلات دي قبل ما تكمل.",
        count: r.length,
        examples: r.map((x) => `تحويل ${x.id}: ${x.name ?? "—"} (مخزن ${x.kind})`),
        href: "/v2/staff/operations",
      };
    },
  },
  {
    id: "storekeepers_unassigned",
    group: "stock",
    title: "أمناء مخازن من غير مخزن معيّن",
    run: async () => {
      // قرار W2: الأمين من غير تعيين مايشوفش ولا يتحرك في أي مخزن لحد ما تعيّنه الإدارة
      const r = await rows<{ name: string }>(sql`
        SELECT u.full_name AS name FROM system_users u
        WHERE u.role = 'storekeeper' AND u.status = 'active'
          AND NOT EXISTS (SELECT 1 FROM warehouse_keepers k WHERE k.user_id = u.id)
        ORDER BY u.full_name LIMIT 50`);
      if (!r.length) return { status: "ok", message: "كل أمناء المخازن معيّنين على مخزن." };
      return {
        status: "warn",
        message: `${countWord(r.length, { one: "أمين مخزن", two: "أمينين مخزن", few: "أمناء مخازن", many: "أمين مخزن" })} من غير مخزن معيّن، وماحدش منهم هيشوف حاجة.`,
        action: "ادخل على المخازن وعيّن لكل أمين المخزن بتاعه.",
        count: r.length,
        examples: r.map((x) => x.name),
        href: "/v2/staff/warehouses",
      };
    },
  },

  {
    id: "supplier_returns_stale",
    group: "stock",
    title: "مرتجعات موردين معلّقة من فترة",
    run: async () => {
      const r = await rows<{ number: string; status: string; days: number }>(sql`
        SELECT return_number AS number, status, floor(extract(epoch FROM (now() - requested_at)) / 86400)::int AS days
        FROM supplier_returns
        WHERE status IN ('requested', 'approved') AND requested_at < now() - make_interval(days => ${RTV_STALE_DAYS})
        ORDER BY requested_at LIMIT 50`);
      if (!r.length) return { status: "ok", message: "مفيش مرتجعات موردين معلّقة." };
      const label = (s: string) => (s === "requested" ? "مستني الاعتماد" : "مستني الصرف");
      return {
        status: "warn",
        message: `${countWord(r.length, { one: "مرتجع مورد", two: "مرتجعين موردين", few: "مرتجعات موردين", many: "مرتجع مورد" })} معلّق من أكتر من ${RTV_STALE_DAYS} أيام.`,
        action: "اعتمد أو اصرف كل مرتجع، أو الغيه لو المورد اتفق على حاجة تانية.",
        count: r.length,
        examples: r.map((x) => `${x.number}: ${label(x.status)} من ${x.days} يوم`),
        href: "/v2/staff/supplier-returns",
      };
    },
  },

  {
    id: "feedback_callback_overdue",
    group: "customers",
    title: "شكاوى عملاء اتأخر الاتصال بيها",
    run: async () => {
      const r = await rows<{ company: string; batch: string; hours: number }>(sql`
        SELECT c.company_name AS company, f.batch_ref AS batch, floor(extract(epoch FROM (now() - t.due_at)) / 3600)::int AS hours
        FROM human_tasks t
        JOIN order_feedback f ON f.task_id = t.id
        JOIN portal_customers c ON c.id = f.company_id
        WHERE t.kind = 'complaint_callback' AND t.status IN ('open', 'in_progress') AND t.due_at < now()
        ORDER BY t.due_at LIMIT 50`);
      if (!r.length) return { status: "ok", message: "مفيش شكاوى متأخرة الاتصال بيها." };
      return {
        status: "warn",
        message: `${countWord(r.length, { one: "شكوى", two: "شكوتين", few: "شكاوى", many: "شكوى" })} عملاء عدّى موعد الاتصال بيها ولسه ماتقفلتش.`,
        action: "اتصل بالعميل وسجّل نتيجة المكالمة في المهمة. المهمة بتتصعّد للمدير التنفيذي تلقائيًا بعد التأخير.",
        count: r.length,
        examples: r.map((x) => `${x.company} (${x.batch}): متأخرة ${x.hours} ساعة`),
        href: "/v2/staff/order-feedback",
      };
    },
  },

  {
    id: "safety_ack_overdue",
    group: "customers",
    title: "عملاء ماأقرّوش بإشعار سلامة في المهلة",
    run: async () => {
      const r = await rows<{ company: string; lot: string; hours: number }>(sql`
        SELECT c.company_name AS company, n.lot_number AS lot, floor(extract(epoch FROM (now() - r.ack_due_at)) / 3600)::int AS hours
        FROM safety_notice_recipients r
        JOIN safety_notices n ON n.id = r.notice_id
        JOIN portal_customers c ON c.id = r.company_id
        WHERE n.status = 'sent' AND r.status = 'pending' AND r.ack_due_at < now()
        ORDER BY r.ack_due_at LIMIT 50`);
      if (!r.length) return { status: "ok", message: "كل العملاء أقرّوا بإشعارات السلامة في مهلتها." };
      return {
        status: "warn",
        message: `${countWord(r.length, { one: "عميل", two: "عميلين", few: "عملاء", many: "عميل" })} ماأقرّش بإشعار سلامة أو استدعاء في المهلة.`,
        action: "اتصل بالعميل وتأكد إنه استلم الإشعار، وسجّل النتيجة في مهمة المتابعة. الاستدعاء مايتقفلش وفيه عميل ما أقرّش.",
        count: r.length,
        examples: r.map((x) => `${x.company} (تشغيلة ${x.lot}): متأخر ${x.hours} ساعة`),
        href: "/v2/staff/safety-notices",
      };
    },
  },

  {
    id: "sales_returns_stale",
    group: "stock",
    title: "مرتجعات عملاء معلّقة من فترة",
    run: async () => {
      const r = await rows<{ number: string; status: string; days: number }>(sql`
        SELECT number, status, floor(extract(epoch FROM (now() - requested_at)) / 86400)::int AS days
        FROM sales_returns
        WHERE status IN ('requested', 'received', 'inspected') AND requested_at < now() - make_interval(days => ${RETURN_STALE_DAYS})
        ORDER BY requested_at LIMIT 50`);
      if (!r.length) return { status: "ok", message: "مفيش مرتجعات معلّقة." };
      const label = (s: string) => (s === "requested" ? "مستني الاستلام" : s === "received" ? "مستني الفحص" : "مستني الاعتماد");
      return {
        status: "warn",
        message: `${countWord(r.length, { one: "مرتجع", two: "مرتجعين", few: "مرتجعات", many: "مرتجع" })} معلّق من أكتر من ${RETURN_STALE_DAYS} أيام. البضاعة المرتجعة بتفضل برّه رصيد المخزن وإشعار الدائن ماتصدرش لحد ما المرتجع يتقفل.`,
        action: "كمّل الخطوة الجاية في كل مرتجع (استلام ← فحص ← اعتماد)، أو الغيه لو العميل مارجّعش.",
        count: r.length,
        examples: r.map((x) => `${x.number}: ${label(x.status)} من ${x.days} يوم`),
        href: "/v2/staff/sales-returns",
      };
    },
  },


  // ───────── الأخطاء ─────────
  {
    id: "recent_errors",
    group: "errors",
    title: "أخطاء السيرفر آخر ٢٤ ساعة",
    run: async () => {
      // تنظيف القديم (٣٠ يوم) — لو فشل مش مشكلة
      void purgeOldErrorEvents().catch(() => undefined);
      const n = await count(sql`SELECT count(*)::int AS n FROM app_error_events WHERE created_at > now() - interval '1 day'`);
      if (!n) return { status: "ok", message: "مفيش أخطاء غير متوقعة آخر ٢٤ ساعة." };
      const top = await rows<{ path: string; method: string; n: number; ref: string; msg: string | null; mins: number }>(sql`
        SELECT path, method, count(*)::int AS n, (array_agg(reference ORDER BY created_at DESC))[1] AS ref,
               (array_agg(message ORDER BY created_at DESC))[1] AS msg,
               GREATEST(0, round(extract(epoch FROM (now() - max(created_at))) / 60))::int AS mins
        FROM app_error_events WHERE created_at > now() - interval '1 day'
        GROUP BY path, method ORDER BY n DESC LIMIT 5`);
      return {
        status: statusFromCount(n, { warnAt: 1, badAt: 10 }),
        message: `حصل ${countWord(n, { one: "خطأ واحد", two: "خطآن", few: "أخطاء", many: "خطأ" })} غير متوقع آخر ٢٤ ساعة. يعني في شاشة أو عملية فشلت مع مستخدم.`,
        action: "ابعت المرجع (ERR-…) للدعم الفني عشان يوصل للسبب بالظبط. لو الأخطاء في نفس المكان، هو ده المكان المعطّل.",
        count: n,
        examples: top.map((t) => `${t.path} (${t.n} مرة) — ${(t.msg ?? "").replace(/\s+/g, " ").trim().slice(0, 110) || "من غير رسالة"} — مرجع ${t.ref} — آخر مرة ${agoText(t.mins)}`),
      };
    },
  },
];

export const HEALTH_CHECK_IDS = DEFS.map((d) => d.id);

export async function runSystemHealth(): Promise<HealthReport> {
  const checks = await runAll(DEFS);
  return buildReport(checks);
}

export type { CheckOutcome };
