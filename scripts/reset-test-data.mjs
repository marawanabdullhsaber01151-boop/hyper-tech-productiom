#!/usr/bin/env node
/**
 * تصفير النظام للتجربة: بيمسح كل البيانات ويسيب بس:
 *   1) المستخدمين وصلاحياتهم وتفضيلاتهم وجلساتهم.
 *   2) كل جداول «البيانات الأساسية» (أي جدول اسمه بيبدأ بـ foundation_).
 *   3) إعدادات النظام اللي لو اتمسحت النظام بيقف (ترقيم المستندات، سياسات الاعتماد، دليل الحسابات،
 *      المخازن الافتراضية الثلاثة، إلخ). ده اتعلّمناه من حادثة حقيقية، شوف التعليق تحت.
 * وكل حاجة تانية بتتمسح: الإنتاج، البوابة والعملاء، المخازن وأرصدتها، المبيعات، المشتريات، الحسابات، الجودة، التخطيط،
 * المحادثات، الإشعارات، سلة المحذوفات، وسجل النشاط وسجل التدقيق.
 *
 * بيتحدّث لوحده: الجداول بتتكتشف من القاعدة نفسها (مش قايمة مكتوبة بإيد)، فأي جدول تضيفه بعدين بيتمسح تلقائيًا،
 * وأي جدول بتزرع فيه هجرة بيانات إعداد (INSERT في migrations/) بيتحمي تلقائيًا. القايمتين الوحيدتين اللي ممكن تتعدّل:
 * ALWAYS_PROTECTED (محمي دايمًا) وWIPE_EVEN_IF_SEEDED (بيتمسح حتى لو الهجرة زرعت فيه).
 *
 * الأمان (العملية دي نهائية):
 *   - --dry-run   : بيعرض الخطة بس ومابيلمسش حاجة.
 *   - --rehearse  : بينفّذ كل حاجة فعليًا جوه transaction ويتأكد إن المحمي ماتأثرش، وبعدين بيعمل ROLLBACK (بروفة من غير أثر).
 *   - التنفيذ الحقيقي بيطلب تكتب RESET بالظبط، ومفيش طريقة تتخطى السؤال.
 *   - قبل الحقيقي: خُد فرع (Branch) من Neon كنسخة احتياطية (مجاني، ثواني).
 *   - بيتأكد قبل الـCOMMIT إن عدد صفوف كل جدول محمي زي ما كان، ولو فيه فرق بيعمل ROLLBACK.
 *
 * الاستخدام:
 *   node scripts/reset-test-data.mjs --dry-run
 *   node scripts/reset-test-data.mjs --rehearse
 *   node scripts/reset-test-data.mjs
 *   خيارات: --keep t1,t2  (حماية جداول زيادة)   --keep-warehouses  (ماتمسحش المخازن اللي أضفتها)
 */
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

// ⚠️ القايمة دي اتوسّعت بعد حادثة حقيقية: تشغيل السكريبت قبل حماية phase0_number_sequences مسحها فعليًا،
// فبطلت كل عملية إنشاء أمر إنتاج/دفعة/طلب شراء (رسالة: "ترقيم المرحلة 00 غير مُعرّف") لحد ما اتستعادت يدويًا
// (scripts/restore-seeded-config.sql). أي جدول فيه صفوف إعداد (مش بيانات اختبار) لازم يتضاف هنا فورًا.
const ALWAYS_PROTECTED = [
  // المستخدمين وكل اللي يخصهم
  "system_users",
  "permission_overrides", // استثناءات الصلاحيات الفردية
  "delegations", // تفويضات الصلاحيات بين المستخدمين
  "user_preferences",
  "login_sessions", // مسحها بيطلّع كل المستخدمين برّه
  "chat_push_subscriptions", // أجهزة المستخدمين
  "chat_staff_access",
  "warehouse_keepers", // تعيين أمناء المخازن
  "production_scrap_reasons", // كتالوج أسباب الهالك (إعداد)
  // إعدادات النظام
  "system_settings",
  "_migrations_applied",
  "phase0_number_sequences", // ترقيم أوامر الإنتاج/الدفعات/طلبات الشراء... (بيتصفّر مش بيتمسح)
  "approval_policies", // سقوف اعتماد المبيعات/المشتريات/المحاسبة
  "sod_rules", // قواعد فصل المهام
  "delivery_method_rules",
  "warehouses", // المخازن الافتراضية الثلاثة: من غيرها أي حركة مخزون بتفشل (WH_NO_DEFAULT)
  "gl_accounts", // دليل الحسابات
  "portal_roles", // أدوار البوابة الجاهزة
  "portal_settings",
  "portal_channels",
  "chat_settings",
  "chat_quick_replies",
  "backup_runs", // سجل النسخ الاحتياطي (تشغيلي، مش بيانات أعمال)
];
/** أي جدول اسمه بيبدأ بالبادئات دي محمي (صفحة «البيانات الأساسية»). */
const KEEP_PREFIXES = ["foundation_"];
/** جداول الهجرات بتزرع فيها صفوف بس هي بيانات (backfill) مش إعدادات: بتتمسح. */
const WIPE_EVEN_IF_SEEDED = ["stock_balances", "workflow_events", "production_transition_events"];
/** جداول محمية عدّاداتها بتترجع للبداية. */
const RESET_COUNTERS = [{ table: "phase0_number_sequences", set: `next_value = 1, updated_at = now()` }];

function parseArgs(argv) {
  const keepIndex = argv.indexOf("--keep");
  return {
    dryRun: argv.includes("--dry-run"),
    rehearse: argv.includes("--rehearse"),
    keepWarehouses: argv.includes("--keep-warehouses"),
    keep: keepIndex >= 0 && argv[keepIndex + 1] ? argv[keepIndex + 1].split(",").map((s) => s.trim()).filter(Boolean) : [],
  };
}

async function confirm(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => rl.question(question, (a) => { rl.close(); resolve(a.trim()); }));
}

/** الجداول اللي الهجرات بتعمل INSERT فيها (بيانات إعداد). */
export function seededTables() {
  const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "migrations");
  const found = new Set();
  if (!fs.existsSync(dir)) return found;
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith(".sql")) continue;
    const text = fs.readFileSync(path.join(dir, f), "utf8");
    for (const m of text.matchAll(/INSERT\s+INTO\s+"?([a-z_0-9]+)"?/gi)) found.add(m[1].toLowerCase());
  }
  return found;
}

export function classify(allTables, { keep = [], seeded = new Set() } = {}) {
  const extra = new Set(keep);
  const wipeAnyway = new Set(WIPE_EVEN_IF_SEEDED);
  const protectedAlways = new Set(ALWAYS_PROTECTED);
  const kept = new Map();
  const cleared = [];
  for (const t of allTables) {
    let why = null;
    if (protectedAlways.has(t)) why = "محمي دايمًا (مستخدمين/إعدادات)";
    else if (KEEP_PREFIXES.some((p) => t.startsWith(p))) why = "البيانات الأساسية";
    else if (extra.has(t)) why = "اتحمى بـ --keep";
    else if (seeded.has(t) && !wipeAnyway.has(t)) why = "هجرة زرعت فيه صفوف إعداد";
    if (why) kept.set(t, why);
    else cleared.push(t);
  }
  return { kept, cleared };
}

const q = (id) => `"${String(id).replace(/"/g, '""')}"`;

async function main() {
  await import("dotenv/config");
  if (!process.env.DATABASE_URL) {
    console.error("❌ DATABASE_URL غير موجود في البيئة. لم يُنفَّذ أي شيء.");
    process.exit(1);
  }
  const opts = parseArgs(process.argv.slice(2));
  const { default: pkg } = await import("pg");
  const pool = new pkg.Pool({ connectionString: process.env.DATABASE_URL });
  try {
    const { rows } = await pool.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`);
    const allTables = rows.map((r) => r.tablename);
    const { kept, cleared } = classify(allTables, { keep: opts.keep, seeded: seededTables() });
    for (const k of opts.keep) if (!allTables.includes(k)) console.warn(`⚠️ --keep: الجدول "${k}" مش موجود`);

    // علاقات (Foreign Keys) من جدول محمي لجدول هيتمسح: لازم نفكها مؤقتًا ونفضّي العمود، وإلا TRUNCATE يفشل أو يمسح المحمي.
    const { rows: fks } = await pool.query(
      `SELECT c.conname AS name, cl.relname AS child, pl.relname AS parent, pg_get_constraintdef(c.oid) AS def, c.confdeltype AS del_type,
              array_agg(a.attname::text ORDER BY k.ord) AS cols, bool_or(a.attnotnull) AS has_notnull
       FROM pg_constraint c
       JOIN pg_class cl ON cl.oid = c.conrelid JOIN pg_namespace n ON n.oid = cl.relnamespace AND n.nspname = 'public'
       JOIN pg_class pl ON pl.oid = c.confrelid
       JOIN LATERAL unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord) ON true
       JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
       WHERE c.contype = 'f' GROUP BY c.conname, cl.relname, pl.relname, c.oid`,
    );
    for (const f of fks) f.cols = Array.isArray(f.cols) ? f.cols : String(f.cols).replace(/^{|}$/g, "").split(",");
    const edges = fks.filter((f) => kept.has(f.child) && cleared.includes(f.parent));
    // علاقة ON DELETE CASCADE: صفوف الجدول المحمي اللي بتشاور على بيانات هتتمسح كانت هتتمسح معاها أصلًا (زي قنوات عضو بوابة، أدوار شركة، أجهزة عميل) فبنمسحها هي بس.
    for (const e of edges) e.cascade = e.del_type === "c";
    const blockers = edges.filter((e) => e.has_notnull && !e.cascade);

    console.log(`\nقاعدة البيانات: ${maskConnectionString(process.env.DATABASE_URL)}\n`);
    console.log(`هيتفضّى ${cleared.length} جدول:`);
    for (const t of cleared) console.log(`  - ${t}`);
    console.log(`\nمحفوظ (${kept.size}):`);
    for (const [t, why] of kept) console.log(`  - ${t}  [${why}]`);
    if (edges.length) {
      console.log(`\nعلاقات من جدول محمي لجدول هيتفضّى (بتتفك مؤقتًا):`);
      for (const e of edges) console.log(`  - ${e.child}(${e.cols.join(",")}) ← ${e.parent}  [${e.cascade ? "بتتمسح الصفوف اللي بتشاور على بيانات متمسوحة" : "عمودها بيتفضّى"}]`);
    }
    if (blockers.length) {
      console.error(`\n❌ جدول محمي عمود إجباري فيه بيشاور على جدول هيتمسح، فمينفعش نكمل:`);
      for (const b of blockers) console.error(`  - ${b.child}(${b.cols.join(",")}) ← ${b.parent}. احمي الجدول ده بـ --keep ${b.parent} أو بلّغ المهندس.`);
      process.exit(1);
    }
    console.log(`\nهيتصفّر: ${RESET_COUNTERS.map((c) => c.table).join(", ")}${opts.keepWarehouses ? "" : " | هتتمسح المخازن غير الافتراضية وتعييناتها"}`);

    if (opts.dryRun) {
      console.log("\n(--dry-run) لم يتم تنفيذ أي تغيير فعلي.");
      return;
    }
    if (!opts.rehearse) {
      console.log("\n⚠️  ده إجراء لا يمكن التراجع عنه. كل بيانات الجداول اللي هتتفضّى هتتمسح نهائيًا (بما فيها سجل النشاط وسجل التدقيق).");
      console.log("    تأكد إنك خدت فرع (Branch) من Neon قبل ما تكمل. ولو عايز بروفة من غير أثر استخدم --rehearse.");
      const answer = await confirm("اكتب RESET بالظبط وادوس Enter للتأكيد، أو أي حاجة تانية للإلغاء: ");
      if (answer !== "RESET") {
        console.log("تم الإلغاء — لم يتم تنفيذ أي شيء.");
        return;
      }
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // صيانة معلنة على سجل التدقيق (هجرة 0077) — بتنتهي مع الـtransaction
      await client.query("SET LOCAL hypertech.audit_maintenance = 'on'");

      const before = new Map();
      for (const t of kept.keys()) before.set(t, Number((await client.query(`SELECT count(*)::int AS n FROM ${q(t)}`)).rows[0].n));

      for (const e of edges) await client.query(`ALTER TABLE ${q(e.child)} DROP CONSTRAINT ${q(e.name)}`);
      const cascadeRemoved = new Map();
      for (const e of edges.filter((x) => x.cascade)) {
        const r = await client.query(`DELETE FROM ${q(e.child)} WHERE ${e.cols.map((c) => `${q(c)} IS NOT NULL`).join(" OR ")}`);
        cascadeRemoved.set(e.child, (cascadeRemoved.get(e.child) ?? 0) + (r.rowCount ?? 0));
      }
      for (const e of edges.filter((x) => !x.cascade)) await client.query(`UPDATE ${q(e.child)} SET ${e.cols.map((c) => `${q(c)} = NULL`).join(", ")}`);
      await client.query(`TRUNCATE TABLE ${cleared.map(q).join(", ")} RESTART IDENTITY`);
      for (const e of edges) await client.query(`ALTER TABLE ${q(e.child)} ADD CONSTRAINT ${q(e.name)} ${e.def}`);

      for (const c of RESET_COUNTERS) if (kept.has(c.table)) await client.query(`UPDATE ${q(c.table)} SET ${c.set}`);

      let removedWarehouses = 0;
      if (!opts.keepWarehouses && kept.has("warehouses")) {
        if (kept.has("warehouse_keepers")) await client.query(`DELETE FROM warehouse_keepers WHERE warehouse_id IN (SELECT id FROM warehouses WHERE is_default = false)`);
        removedWarehouses = (await client.query(`DELETE FROM warehouses WHERE is_default = false`)).rowCount ?? 0;
      }

      // تحقق قبل الحفظ: كل جدول محمي عدد صفوفه زي ما كان (ماعدا المخازن وتعييناتها اللي مسحناها قصدًا)
      const expectedChange = new Set([...(opts.keepWarehouses ? [] : ["warehouses", "warehouse_keepers"]), ...cascadeRemoved.keys()]);
      const problems = [];
      for (const [t, n] of before) {
        const now = Number((await client.query(`SELECT count(*)::int AS n FROM ${q(t)}`)).rows[0].n);
        if (now !== n && !expectedChange.has(t)) problems.push(`${t}: كان ${n} بقى ${now}`);
      }
      for (const t of cleared) {
        const now = Number((await client.query(`SELECT count(*)::int AS n FROM ${q(t)}`)).rows[0].n);
        if (now !== 0) problems.push(`${t}: لسه فيه ${now} صف`);
      }
      if (problems.length) throw new Error(`فشل التحقق، اتعمل ROLLBACK: ${problems.join(" | ")}`);

      if (opts.rehearse) {
        await client.query("ROLLBACK");
        console.log(`\n✅ البروفة نجحت (اتعمل ROLLBACK، مفيش أي أثر): هيتفضّى ${cleared.length} جدول والمحمي سليم.`);
      } else {
        await client.query("COMMIT");
        for (const [t, n] of cascadeRemoved) if (n) console.log(`   (اتمسح ${n} صف من ${t} كانوا تابعين لبيانات متمسوحة)`);
        console.log(`\n✅ تم تصفير النظام: اتفضّى ${cleared.length} جدول${removedWarehouses ? `، واتمسح ${removedWarehouses} مخزن غير افتراضي` : ""}. المستخدمين والبيانات الأساسية والإعدادات سليمة.`);
      }
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

function maskConnectionString(url) {
  try {
    const u = new URL(url);
    if (u.password) u.password = "****";
    return u.toString();
  } catch {
    return "(تعذّر قراءة عنوان الاتصال)";
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error("❌ فشل التنفيذ:", err.message);
    process.exit(1);
  });
}
