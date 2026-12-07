-- 0121 — ترقيم منفصل لأوامر الإنتاج الداخلية للمنتجات الوسيطة (WPO-) — خطة المنتج الوسيط WIP-1
-- أوامر العميل بتفضل PO-، والداخلي له سلسلته عشان يتميّز في القوائم والتقارير والتدقيق.
-- Rollback: DELETE FROM phase0_number_sequences WHERE sequence_key = 'wip_production_order';
INSERT INTO "phase0_number_sequences" ("sequence_key", "prefix", "next_value", "padding")
VALUES ('wip_production_order', 'WPO-', 1, 6)
ON CONFLICT ("sequence_key") DO NOTHING;
