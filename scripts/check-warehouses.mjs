#!/usr/bin/env node
/**
 * فحص حي لتريجرات المخازن (هجرة 0110) على القاعدة الحقيقية، من غير ما يسيب أثر:
 * كل حاجة بتحصل جوه معاملة واحدة وبتتلغي (ROLLBACK) في الآخر، حتى لو كله نجح.
 * التشغيل: node scripts/check-warehouses.mjs   (محتاج DATABASE_URL، ومحتاج الهجرة 0110 تكون اتطبّقت)
 */
import "dotenv/config";
import pkg from "pg";

const { Pool } = pkg;
if (!process.env.DATABASE_URL) {
  console.error("❌ DATABASE_URL مطلوب.");
  process.exit(2);
}
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.PGSSLMODE === "disable" ? false : process.env.PGSSL_STRICT === "true" ? true : { rejectUnauthorized: false },
});

const results = [];
const check = (name, ok, extra = "") => {
  results.push(ok);
  console.log(`${ok ? "✔" : "✘"} ${name}${ok ? "" : extra ? " — " + extra : ""}`);
};

/** يجرّب جملة المفروض تفشل برسالة فيها الكلمة دي، من غير ما يبوّظ المعاملة (savepoint). */
async function expectFail(c, label, sql, params, needle) {
  await c.query("SAVEPOINT sp");
  try {
    await c.query(sql, params);
    check(label, false, "المفروض كانت تفشل");
  } catch (e) {
    check(label, String(e.message).includes(needle), `الرسالة: ${e.message}`);
  }
  await c.query("ROLLBACK TO SAVEPOINT sp");
}

const totals = async (c, id) => {
  const { rows } = await c.query(
    `SELECT i.qty::numeric AS iq, i.reserved_qty::numeric AS ir, i.quarantine_qty::numeric AS ik,
            COALESCE(sum(b.qty),0)::numeric AS bq, COALESCE(sum(b.reserved_qty),0)::numeric AS br, COALESCE(sum(b.quarantine_qty),0)::numeric AS bk
     FROM inventory_items i LEFT JOIN stock_balances b ON b.item_id = i.id WHERE i.id = $1 GROUP BY i.id`,
    [id],
  );
  return rows[0];
};
const same = (t) => Number(t.iq) === Number(t.bq) && Number(t.ir) === Number(t.br) && Number(t.ik) === Number(t.bk);

const c = await pool.connect();
try {
  await c.query("BEGIN");

  const { rows: defs } = await c.query(`SELECT id, kind FROM warehouses WHERE is_default ORDER BY kind`);
  check("التلات مخازن الافتراضية موجودة (خام/تحت تشغيل/تام)", defs.map((d) => d.kind).join() === "finished,raw,wip", JSON.stringify(defs));
  const wh = Object.fromEntries(defs.map((d) => [d.kind, d.id]));

  // صنف خام برصيد: الرصيد لازم يتحط في المخزن الافتراضي للخام
  const raw = (await c.query(`INSERT INTO inventory_items (name, category, qty, reserved_qty) VALUES ('__chk_raw__', 'raw_material', 100, 10) RETURNING id`)).rows[0].id;
  let r = (await c.query(`SELECT warehouse_id, qty, reserved_qty FROM stock_balances WHERE item_id = $1`, [raw])).rows;
  check("صنف جديد برصيد: بيتسجّل في المخزن الافتراضي للخام", r.length === 1 && r[0].warehouse_id === wh.raw && Number(r[0].qty) === 100 && Number(r[0].reserved_qty) === 10, JSON.stringify(r));
  check("إجمالي الصنف = مجموع الأرصدة بعد الإضافة", same(await totals(c, raw)));

  // تعديل مباشر قديم على الإجمالي بيتحوّل لفرق على الافتراضي
  await c.query(`UPDATE inventory_items SET qty = 80 WHERE id = $1`, [raw]);
  let t = await totals(c, raw);
  check("تعديل الإجمالي مباشرة = فرق على الافتراضي، والإجمالي ثابت 80", Number(t.iq) === 80 && same(t), JSON.stringify(t));

  // تحرك رصيد على مخزن تحت التشغيل (مسموح للخام) والإجمالي يتجمع
  await c.query(`INSERT INTO stock_balances (item_id, warehouse_id, qty) VALUES ($1, $2, 20)`, [raw, wh.wip]);
  t = await totals(c, raw);
  check("رصيد في مخزنين: الإجمالي 100 = المجموع", Number(t.iq) === 100 && same(t), JSON.stringify(t));
  await c.query(`UPDATE stock_balances SET qty = qty - 5 WHERE item_id = $1 AND warehouse_id = $2`, [raw, wh.wip]);
  t = await totals(c, raw);
  check("تنقيص رصيد مخزن: الإجمالي بيتبعه (95)", Number(t.iq) === 95 && same(t), JSON.stringify(t));

  // قاعدة النوع: الخام مايتخزنش في مخزن التام
  await expectFail(c, "الخام في مخزن التام مرفوض", `INSERT INTO stock_balances (item_id, warehouse_id, qty) VALUES ($1, $2, 1)`, [raw, wh.finished], "WH_KIND_MISMATCH");
  // رصيد سالب
  await expectFail(c, "رصيد سالب مرفوض", `UPDATE stock_balances SET qty = qty - 1000 WHERE item_id = $1 AND warehouse_id = $2`, [raw, wh.raw], "stock_balances_qty_nonneg");
  await expectFail(c, "تعديل مباشر ينزّل الإجمالي تحت الصفر مرفوض", `UPDATE inventory_items SET qty = -50 WHERE id = $1`, [raw], "stock_balances_qty_nonneg");
  // تغيير الفئة وعليه رصيد في مخزن مايناسبها
  await expectFail(c, "تغيير فئة صنف عليه رصيد خام لتام مرفوض", `UPDATE inventory_items SET category = 'finished_good' WHERE id = $1`, [raw], "WH_KIND_MISMATCH");

  // التام: مخزن التام وتحت التشغيل مسموحين، والخام لأ
  const fg = (await c.query(`INSERT INTO inventory_items (name, category, qty) VALUES ('__chk_fg__', 'finished_good', 7) RETURNING id`)).rows[0].id;
  r = (await c.query(`SELECT warehouse_id FROM stock_balances WHERE item_id = $1`, [fg])).rows;
  check("منتج تام جديد برصيد: في مخزن التام الافتراضي", r.length === 1 && r[0].warehouse_id === wh.finished, JSON.stringify(r));
  await expectFail(c, "التام في مخزن الخام مرفوض", `INSERT INTO stock_balances (item_id, warehouse_id, qty) VALUES ($1, $2, 1)`, [fg, wh.raw], "WH_KIND_MISMATCH");

  // حركة من غير مخزن بتاخد الافتراضي
  const mv = (await c.query(`INSERT INTO stock_movements (inventory_item_id, movement_type, qty, reference_type, reference_id) VALUES ($1, 'in', 1, 'adjustment', 1) RETURNING warehouse_id`, [fg])).rows[0];
  check("حركة من غير مخزن بتاخد مخزن التام الافتراضي", mv.warehouse_id === wh.finished, JSON.stringify(mv));

  // المخازن: افتراضي مايتمسحش ولا يتوقف، النوع ثابت، مخزن عليه رصيد مايتوقفش
  await expectFail(c, "مسح المخزن الافتراضي مرفوض", `DELETE FROM warehouses WHERE id = $1`, [wh.raw], "WH_DEFAULT_LOCKED");
  await expectFail(c, "إيقاف المخزن الافتراضي مرفوض", `UPDATE warehouses SET active = false WHERE id = $1`, [wh.raw], "WH_DEFAULT_LOCKED");
  const b1 = (await c.query(`INSERT INTO warehouses (code, name, kind) VALUES ('__CHK_B1__', '__chk_b1__', 'raw') RETURNING id`)).rows[0].id;
  await expectFail(c, "تغيير نوع مخزن مرفوض", `UPDATE warehouses SET kind = 'wip' WHERE id = $1`, [b1], "WH_KIND_LOCKED");
  await expectFail(c, "مخزن افتراضي تاني لنفس النوع مرفوض", `INSERT INTO warehouses (code, name, kind, is_default) VALUES ('__CHK_B2__', '__chk_b2__', 'raw', true)`, [], "warehouses_one_default_per_kind");
  await c.query(`INSERT INTO stock_balances (item_id, warehouse_id, qty) VALUES ($1, $2, 3)`, [raw, b1]);
  await expectFail(c, "إيقاف مخزن عليه رصيد مرفوض", `UPDATE warehouses SET active = false WHERE id = $1`, [b1], "WH_HAS_STOCK");
  await expectFail(c, "مسح مخزن استُخدم مرفوض", `DELETE FROM warehouses WHERE id = $1`, [b1], "WH_IN_USE");
  await c.query(`UPDATE stock_balances SET qty = 0 WHERE item_id = $1 AND warehouse_id = $2`, [raw, b1]);
  await c.query(`UPDATE warehouses SET active = false WHERE id = $1`, [b1]);
  await expectFail(c, "إدخال رصيد في مخزن موقوف مرفوض", `UPDATE stock_balances SET qty = 5 WHERE item_id = $1 AND warehouse_id = $2`, [raw, b1], "WH_INACTIVE");

  // مسح الصنف بيمسح أرصدته ومايسيبش يتيم
  await c.query(`DELETE FROM stock_movements WHERE inventory_item_id = $1`, [fg]);
  await c.query(`DELETE FROM inventory_items WHERE id = $1`, [fg]);
  r = (await c.query(`SELECT 1 FROM stock_balances WHERE item_id = $1`, [fg])).rows;
  check("مسح الصنف بيمسح أرصدته", r.length === 0);

  // المرحلة ب: أمناء المخازن + مخزن استلام المشتريات (الهجرة 0111)
  const { rows: cols } = await c.query(`SELECT is_nullable FROM information_schema.columns WHERE table_name = 'purchase_receipts' AND column_name = 'warehouse_id'`);
  check("purchase_receipts.warehouse_id موجود ويقبل null (متوافق مع القديم)", cols.length === 1 && cols[0].is_nullable === "YES");
  const { rows: us } = await c.query(`SELECT id FROM system_users ORDER BY id LIMIT 1`);
  if (us.length) {
    const uid = us[0].id;
    const k = (await c.query(`INSERT INTO warehouses (code, name, kind) VALUES ('__CHK_K__', '__chk_k__', 'raw') RETURNING id`)).rows[0].id;
    await c.query(`INSERT INTO warehouse_keepers (warehouse_id, user_id) VALUES ($1, $2)`, [k, uid]);
    await expectFail(c, "تعيين نفس الأمين مرتين مرفوض", `INSERT INTO warehouse_keepers (warehouse_id, user_id) VALUES ($1, $2)`, [k, uid], "warehouse_keepers_unique");
    await c.query(`DELETE FROM warehouses WHERE id = $1`, [k]);
    r = (await c.query(`SELECT 1 FROM warehouse_keepers WHERE warehouse_id = $1`, [k])).rows;
    check("مسح المخزن بيمسح تعيينات أمنائه", r.length === 0);
  }

  // ───── هجرة 0112: التحويلات بين المخازن ─────
  const { rows: tbl } = await c.query(`SELECT to_regclass('warehouse_transfers') AS t, to_regclass('warehouse_transfer_lines') AS l`);
  check("جداول التحويلات موجودة (هجرة 0112)", !!tbl[0].t && !!tbl[0].l, "شغّل npm run db:migrate");
  if (tbl[0].t && tbl[0].l) {
    const w2 = (await c.query(`INSERT INTO warehouses (code, name, kind) VALUES ('__CHK_T__', '__chk_t__', 'wip') RETURNING id`)).rows[0].id;
    const it = (await c.query(`INSERT INTO inventory_items (name, category, qty) VALUES ('__chk_t_item__', 'raw_material', 0) RETURNING id`)).rows[0].id;
    await expectFail(c, "تحويل لنفس المخزن مرفوض", `INSERT INTO warehouse_transfers (from_warehouse_id, to_warehouse_id) VALUES ($1, $1)`, [wh.raw], "warehouse_transfers_distinct_chk");
    await expectFail(c, "حالة تحويل غلط مرفوضة", `INSERT INTO warehouse_transfers (from_warehouse_id, to_warehouse_id, status) VALUES ($1, $2, 'lost')`, [wh.raw, w2], "warehouse_transfers_status_chk");
    const tid = (await c.query(`INSERT INTO warehouse_transfers (from_warehouse_id, to_warehouse_id) VALUES ($1, $2) RETURNING id`, [wh.raw, w2])).rows[0].id;
    await expectFail(c, "كمية مرسلة صفر مرفوضة", `INSERT INTO warehouse_transfer_lines (transfer_id, item_id, qty_sent) VALUES ($1, $2, 0)`, [tid, it], "warehouse_transfer_lines_sent_chk");
    await c.query(`INSERT INTO warehouse_transfer_lines (transfer_id, item_id, qty_sent) VALUES ($1, $2, 5)`, [tid, it]);
    await expectFail(c, "نفس الصنف مرتين في تحويل واحد مرفوض", `INSERT INTO warehouse_transfer_lines (transfer_id, item_id, qty_sent) VALUES ($1, $2, 1)`, [tid, it], "warehouse_transfer_lines_item_unique");
    await expectFail(c, "استلام أكتر من المرسل مرفوض", `UPDATE warehouse_transfer_lines SET qty_received = 6 WHERE transfer_id = $1`, [tid], "warehouse_transfer_lines_recv_chk");
    await expectFail(c, "تغيير مخزن التحويل مرفوض", `UPDATE warehouse_transfers SET to_warehouse_id = $2 WHERE id = $1`, [tid, wh.finished], "WT_CLOSED");
    await c.query(`UPDATE warehouse_transfers SET status = 'received', closed_at = now() WHERE id = $1`, [tid]);
    await expectFail(c, "التحويل المقفول ماينفعش يرجع مُرسَل", `UPDATE warehouse_transfers SET status = 'sent' WHERE id = $1`, [tid], "WT_CLOSED");
    await c.query(`DELETE FROM warehouse_transfers WHERE id = $1`, [tid]);
    r = (await c.query(`SELECT 1 FROM warehouse_transfer_lines WHERE transfer_id = $1`, [tid])).rows;
    check("مسح التحويل بيمسح سطوره", r.length === 0);
  }

  // ───── هجرة 0113: الجرد والتسويات ─────
  const { rows: sct } = await c.query(`SELECT to_regclass('stock_counts') AS t, to_regclass('stock_count_lines') AS l`);
  check("جداول الجرد موجودة (هجرة 0113)", !!sct[0].t && !!sct[0].l, "شغّل npm run db:migrate");
  if (sct[0].t && sct[0].l) {
    const cw = (await c.query(`INSERT INTO warehouses (code, name, kind) VALUES ('__CHK_C__', '__chk_c__', 'raw') RETURNING id`)).rows[0].id;
    const ci = (await c.query(`INSERT INTO inventory_items (name, category, qty) VALUES ('__chk_c_item__', 'raw_material', 0) RETURNING id`)).rows[0].id;
    await expectFail(c, "حالة جرد غلط مرفوضة", `INSERT INTO stock_counts (number, warehouse_id, status) VALUES ('__CHK1__', $1, 'lost')`, [cw], "stock_counts_status_chk");
    await expectFail(c, "فئة ABC غلط مرفوضة", `INSERT INTO stock_counts (number, warehouse_id, abc_class) VALUES ('__CHK2__', $1, 'Z')`, [cw], "stock_counts_abc_chk");
    const sid = (await c.query(`INSERT INTO stock_counts (number, warehouse_id) VALUES ('__CHK3__', $1) RETURNING id`, [cw])).rows[0].id;
    await expectFail(c, "جردين مفتوحين على نفس المخزن مرفوض", `INSERT INTO stock_counts (number, warehouse_id) VALUES ('__CHK4__', $1)`, [cw], "stock_counts_one_open_per_wh");
    await expectFail(c, "كمية معدودة بالسالب مرفوضة", `INSERT INTO stock_count_lines (count_id, item_id, system_qty, counted_qty) VALUES ($1, $2, 1, -1)`, [sid, ci], "stock_count_lines_counted_chk");
    await c.query(`INSERT INTO stock_count_lines (count_id, item_id, system_qty) VALUES ($1, $2, 3)`, [sid, ci]);
    await expectFail(c, "نفس الصنف مرتين في جرد واحد مرفوض", `INSERT INTO stock_count_lines (count_id, item_id, system_qty) VALUES ($1, $2, 3)`, [sid, ci], "stock_count_lines_item_unique");
    await expectFail(c, "الجرد المفتوح ماينفعش يتعتمد من غير تسليم", `UPDATE stock_counts SET status = 'approved' WHERE id = $1`, [sid], "SC_FLOW");
    await c.query(`UPDATE stock_counts SET status = 'cancelled' WHERE id = $1`, [sid]);
    await expectFail(c, "الجرد المقفول ماينفعش يتفتح تاني", `UPDATE stock_counts SET status = 'open' WHERE id = $1`, [sid], "SC_CLOSED");
    const sid2 = (await c.query(`INSERT INTO stock_counts (number, warehouse_id) VALUES ('__CHK5__', $1) RETURNING id`, [cw])).rows[0].id;
    check("بعد قفل الجرد يتفتح جرد جديد على نفس المخزن", !!sid2);
    await c.query(`DELETE FROM stock_counts WHERE id IN ($1, $2)`, [sid, sid2]);
    r = (await c.query(`SELECT 1 FROM stock_count_lines WHERE count_id = $1`, [sid])).rows;
    check("مسح الجرد بيمسح سطوره", r.length === 0);
  }

  // ───── هجرة 0114: ربط المخازن بالدفتر ─────
  const { rows: glv } = await c.query(`SELECT type, normal_side, is_postable FROM gl_accounts WHERE code = '5160'`);
  check("حساب 5160 فروق جرد المخزون موجود (هجرة 0114)", glv.length === 1 && glv[0].type === "expense" && glv[0].normal_side === "debit" && glv[0].is_postable === true, "شغّل npm run db:migrate");
  const { rows: stk } = await c.query(`SELECT code FROM gl_accounts WHERE code IN ('1150','1160','1170') AND is_postable = true`);
  check("حسابات مخزون الأنواع الثلاثة موجودة وتقبل الترحيل", stk.length === 3);
  const { rows: ucol } = await c.query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'warehouse_transfer_lines' AND column_name = 'unit_cost'`);
  check("warehouse_transfer_lines.unit_cost موجود", ucol.length === 1);
  if (ucol.length && tbl[0].t && tbl[0].l) {
    const w3 = (await c.query(`INSERT INTO warehouses (code, name, kind) VALUES ('__CHK_G__', '__chk_g__', 'wip') RETURNING id`)).rows[0].id;
    const it3 = (await c.query(`INSERT INTO inventory_items (name, category, qty) VALUES ('__chk_g_item__', 'raw_material', 0) RETURNING id`)).rows[0].id;
    const t3 = (await c.query(`INSERT INTO warehouse_transfers (from_warehouse_id, to_warehouse_id) VALUES ($1, $2) RETURNING id`, [wh.raw, w3])).rows[0].id;
    await expectFail(c, "لقطة تكلفة بالسالب مرفوضة", `INSERT INTO warehouse_transfer_lines (transfer_id, item_id, qty_sent, unit_cost) VALUES ($1, $2, 1, -1)`, [t3, it3], "warehouse_transfer_lines_cost_chk");
    await c.query(`INSERT INTO warehouse_transfer_lines (transfer_id, item_id, qty_sent, unit_cost) VALUES ($1, $2, 1, 12.5)`, [t3, it3]);
    r = (await c.query(`SELECT unit_cost::text AS u FROM warehouse_transfer_lines WHERE transfer_id = $1`, [t3])).rows;
    check("لقطة التكلفة بتتحفظ بـ4 خانات", r[0]?.u === "12.5000");
  }
  // فحص تقييم المخزون حسب النوع (قراءة بس): كل الأرصدة ليها مخزن بنوع معروف
  const { rows: kinds } = await c.query(`SELECT count(*)::int AS n FROM stock_balances sb JOIN warehouses w ON w.id = sb.warehouse_id WHERE w.kind NOT IN ('raw','wip','finished')`);
  check("كل رصيد في مخزن بنوع من الأنواع الثلاثة", kinds[0].n === 0);

  // ───── هجرة 0115: مرتجعات العملاء وإشعار الدائن ─────
  const { rows: srt } = await c.query(`SELECT to_regclass('sales_returns') AS a, to_regclass('sales_return_lines') AS b, to_regclass('sales_credit_notes') AS c`);
  check("جداول المرتجعات وإشعار الدائن موجودة (هجرة 0115)", !!srt[0].a && !!srt[0].b && !!srt[0].c, "شغّل npm run db:migrate");
  const { rows: seqs } = await c.query(`SELECT sequence_key FROM phase0_number_sequences WHERE sequence_key IN ('sales_return','credit_note')`);
  check("ترقيم RET وCN موجود", seqs.length === 2);
  if (srt[0].a && srt[0].b && srt[0].c) {
    const ord = (await c.query(`SELECT o.id AS oid, i.id AS iid, oi.id AS oiid FROM sales_orders o JOIN sales_invoices i ON i.order_id = o.id JOIN sales_order_items oi ON oi.order_id = o.id WHERE oi.inventory_item_id IS NOT NULL LIMIT 1`)).rows[0];
    if (!ord) {
      check("اختبار سلوك المرتجعات (محتاج فاتورة بصنف مخزن؛ مفيش دلوقتي)", true);
    } else {
      const rid = (await c.query(`INSERT INTO sales_returns (number, order_id, invoice_id, reason) VALUES ('__CHK_R__', $1, $2, 'فحص') RETURNING id`, [ord.oid, ord.iid])).rows[0].id;
      await expectFail(c, "حالة مرتجع غلط مرفوضة", `INSERT INTO sales_returns (number, order_id, invoice_id, reason, status) VALUES ('__CHK_R2__', $1, $2, 'فحص', 'lost')`, [ord.oid, ord.iid], "sales_returns_status_check");
      await expectFail(c, "سبب أقصر من 3 حروف مرفوض", `INSERT INTO sales_returns (number, order_id, invoice_id, reason) VALUES ('__CHK_R3__', $1, $2, 'x')`, [ord.oid, ord.iid], "sales_returns_reason_check");
      await expectFail(c, "قفز من requested لـapproved مرفوض", `UPDATE sales_returns SET status = 'approved' WHERE id = $1`, [rid], "SR_FLOW");
      const it = (await c.query(`SELECT inventory_item_id AS iid FROM sales_order_items WHERE id = $1`, [ord.oiid])).rows[0].iid;
      await c.query(`INSERT INTO sales_return_lines (return_id, order_item_id, item_id, description, qty_requested, unit_price) VALUES ($1, $2, $3, 'x', 1, 1)`, [rid, ord.oiid, it]);
      await expectFail(c, "نفس بند الأمر مرتين في مرتجع واحد مرفوض", `INSERT INTO sales_return_lines (return_id, order_item_id, item_id, description, qty_requested, unit_price) VALUES ($1, $2, $3, 'x', 1, 1)`, [rid, ord.oiid, it], "sales_return_lines_item_unique");
      await expectFail(c, "سليم + تالف مايساويش المستلم مرفوض", `UPDATE sales_return_lines SET qty_received = 5, qty_good = 1, qty_scrap = 1 WHERE return_id = $1`, [rid], "sales_return_lines_split_chk");
      await c.query(`UPDATE sales_returns SET status = 'cancelled' WHERE id = $1`, [rid]);
      await expectFail(c, "المرتجع المقفول ماينفعش يتعدّل", `UPDATE sales_returns SET reason = 'تغيير' WHERE id = $1`, [rid], "SR_CLOSED");
      await expectFail(c, "سطور المرتجع المقفول ثابتة", `UPDATE sales_return_lines SET note = 'تغيير' WHERE return_id = $1`, [rid], "SR_CLOSED");
      await expectFail(c, "المرتجع مابيتحذفش", `DELETE FROM sales_returns WHERE id = $1`, [rid], "SR_NO_DELETE");
    }
    const { rows: cnTrg } = await c.query(`SELECT tgname FROM pg_trigger WHERE tgname = 'sales_credit_notes_guard'`);
    check("إشعار الدائن محمي من التعديل والحذف (trigger)", cnTrg.length === 1);
  }

  // ───── هجرة 0116: مرتجعات الموردين وإشعار المدين ─────
  const { rows: rtv } = await c.query(`SELECT to_regclass('supplier_returns') AS a, to_regclass('supplier_return_lines') AS b, to_regclass('supplier_debit_notes') AS c`);
  check("جداول مرتجعات الموردين وإشعار المدين موجودة (هجرة 0116)", !!rtv[0].a && !!rtv[0].b && !!rtv[0].c, "شغّل npm run db:migrate");
  const { rows: rseq } = await c.query(`SELECT sequence_key FROM phase0_number_sequences WHERE sequence_key IN ('supplier_return','debit_note')`);
  check("ترقيم RTV وDN موجود", rseq.length === 2);
  if (rtv[0].a && rtv[0].b && rtv[0].c) {
    const rc = (await c.query(`SELECT rc.id AS rid, rc.po_id AS pid, rc.warehouse_id AS wid, l.id AS lid, l.po_item_id AS piid, l.inventory_item_id AS iid FROM purchase_receipts rc JOIN purchase_receipt_lines l ON l.receipt_id = rc.id WHERE rc.status IN ('accepted','partially_accepted') AND rc.warehouse_id IS NOT NULL AND coalesce(l.qty_accepted, 0) > 0 LIMIT 1`)).rows[0];
    if (!rc) {
      check("اختبار سلوك مرتجعات الموردين (محتاج استلام مقبول؛ مفيش دلوقتي)", true);
    } else {
      const ins = `INSERT INTO supplier_returns (return_number, po_id, receipt_id, warehouse_id, reason, requested_by`;
      const rid = (await c.query(`${ins}) VALUES ('__CHK_V__', $1, $2, $3, 'فحص', 0) RETURNING id`, [rc.pid, rc.rid, rc.wid])).rows[0].id;
      await expectFail(c, "حالة مرتجع مورد غلط مرفوضة", `${ins}, status) VALUES ('__CHK_V2__', $1, $2, $3, 'فحص', 0, 'lost')`, [rc.pid, rc.rid, rc.wid], "supplier_returns_status_check");
      await expectFail(c, "سبب أقصر من 3 حروف مرفوض", `${ins}) VALUES ('__CHK_V3__', $1, $2, $3, 'x', 0)`, [rc.pid, rc.rid, rc.wid], "supplier_returns_reason_check");
      await expectFail(c, "قفز من requested لـdispatched مرفوض", `UPDATE supplier_returns SET status = 'dispatched' WHERE id = $1`, [rid], "RTV_FLOW");
      const li = `INSERT INTO supplier_return_lines (return_id, receipt_line_id, po_item_id, inventory_item_id, description, qty, unit_price, amount) VALUES ($1, $2, $3, $4, 'x', `;
      await c.query(`${li}1, 1, 1)`, [rid, rc.lid, rc.piid, rc.iid]);
      await expectFail(c, "نفس بند الإيصال مرتين في مرتجع واحد مرفوض", `${li}1, 1, 1)`, [rid, rc.lid, rc.piid, rc.iid], "supplier_return_lines_return_id_receipt_line_id_key");
      await expectFail(c, "كمية صفر مرفوضة", `UPDATE supplier_return_lines SET qty = 0 WHERE return_id = $1`, [rid], "supplier_return_lines_qty_check");
      await c.query(`UPDATE supplier_returns SET status = 'cancelled' WHERE id = $1`, [rid]);
      await expectFail(c, "المرتجع المقفول ماينفعش يتعدّل", `UPDATE supplier_returns SET reason = 'تغيير' WHERE id = $1`, [rid], "RTV_CLOSED");
      await expectFail(c, "بنود المرتجع المقفول ثابتة", `UPDATE supplier_return_lines SET description = 'تغيير' WHERE return_id = $1`, [rid], "RTV_CLOSED");
      await expectFail(c, "المرتجع مابيتحذفش", `DELETE FROM supplier_returns WHERE id = $1`, [rid], "RTV_NO_DELETE");
    }
    const { rows: dnTrg } = await c.query(`SELECT tgname FROM pg_trigger WHERE tgname = 'supplier_debit_notes_guard'`);
    check("إشعار المدين محمي من التعديل والحذف (trigger)", dnTrg.length === 1);
  }

  // ───── هجرة 0117: العكس بدل الحذف ─────
  const { rows: ix } = await c.query(`SELECT indexname FROM pg_indexes WHERE indexname IN ('stock_movements_reversal_uniq','stock_movements_item_wh_idx')`);
  check("فهارس العكس والرصيد موجودة (هجرة 0117)", ix.length === 2, "شغّل npm run db:migrate");
  if (ix.length === 2) {
    const mv = (await c.query(`SELECT id, inventory_item_id AS iid, warehouse_id AS wid FROM stock_movements WHERE warehouse_id IS NOT NULL AND coalesce(reference_type, '') <> 'reversal' ORDER BY id DESC LIMIT 1`)).rows[0];
    if (!mv) {
      check("اختبار منع العكس المزدوج (محتاج حركة؛ مفيش دلوقتي)", true);
    } else {
      const rev = `INSERT INTO stock_movements (inventory_item_id, warehouse_id, movement_type, qty, reference_type, reference_id, notes) VALUES ($1, $2, 'in', 0.001, 'reversal', $3, '__CHK_REV__')`;
      await c.query(rev, [mv.iid, mv.wid, mv.id]);
      await expectFail(c, "عكس نفس الحركة مرتين مرفوض", rev, [mv.iid, mv.wid, mv.id], "stock_movements_reversal_uniq");
    }
  }

  // ───── هجرة 0118: مخزن معروف في تحويلات التشغيل ─────
  const { rows: tcol } = await c.query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'operation_transfers' AND column_name = 'warehouse_id'`);
  check("عمود مخزن التحويل موجود (هجرة 0118)", tcol.length === 1, "شغّل npm run db:migrate");
  if (tcol.length === 1) {
    const { rows: badFk } = await c.query(`SELECT t.id FROM operation_transfers t LEFT JOIN warehouses w ON w.id = t.warehouse_id WHERE t.warehouse_id IS NOT NULL AND w.id IS NULL`);
    check("كل تحويل له مخزن موجود فعلًا", badFk.length === 0);
    const { rows: badKind } = await c.query(`SELECT t.id FROM operation_transfers t JOIN warehouses w ON w.id = t.warehouse_id LEFT JOIN inventory_items i ON i.id = t.inventory_item_id WHERE w.kind <> CASE coalesce(i.category, 'raw_material') WHEN 'wip' THEN 'wip' WHEN 'finished_good' THEN 'finished' ELSE 'raw' END`);
    check("مخزن التحويل من نوع مصدر الصنف (خامة ← خامات، وسيط ← تحت التشغيل)", badKind.length === 0, `تحويلات: ${badKind.map((x) => x.id).join(",")}`);
  }

  // السلامة الشاملة على بيانات الإنتاج الحقيقية (قراءة بس)
  const { rows: bad } = await c.query(`
    SELECT i.id FROM inventory_items i
    LEFT JOIN (SELECT item_id, sum(qty) q, sum(reserved_qty) r, sum(quarantine_qty) k FROM stock_balances GROUP BY item_id) b ON b.item_id = i.id
    WHERE i.qty <> COALESCE(b.q,0) OR i.reserved_qty <> COALESCE(b.r,0) OR i.quarantine_qty <> COALESCE(b.k,0)`);
  check("كل أصناف النظام: الإجمالي = مجموع الأرصدة", bad.length === 0, `أصناف مختلفة: ${bad.map((x) => x.id).join(",")}`);
  const { rows: nowh } = await c.query(`SELECT count(*)::int AS n FROM stock_movements WHERE warehouse_id IS NULL`);
  check("كل الحركات مربوطة بمخزن", nowh[0].n === 0);
} catch (e) {
  results.push(false);
  console.log(`✘ خطأ غير متوقع: ${e.message}`);
} finally {
  await c.query("ROLLBACK").catch(() => undefined);
  c.release();
  await pool.end();
}

const failed = results.filter((x) => !x).length;
console.log(failed ? `\n❌ ${failed} فحص فشل من ${results.length} (ومفيش أي أثر على القاعدة، اتعمل ROLLBACK).` : `\n✅ ${results.length} فحص سليم (ومفيش أي أثر على القاعدة، اتعمل ROLLBACK).`);
process.exit(failed ? 1 : 0);
