-- 0132 — مطابقة أصناف المخزن المربوطة مع «البيانات الأساسية» (ADR 0078)
--   الاسم والحد الأدنى والوحدة بتتحدد من الصنف الأساسي بس. دي تصليح لمرة واحدة للاختلافات الموجودة قبل الفرض في السيرفر.
--   الوحدة بتتغيّر بس لو مفيش رصيد/محجوز/حجر (نفس قاعدة w55)، وسطور الوصفات اللي كانت بالوحدة القديمة بتتصحّح للجديدة قبلها.
-- Rollback: مفيش (تصحيح بيانات). الأصناف المتأثرة كانت مختلفة عن مصدرها أصلًا.

-- 1) سطور الوصفات بالوحدة القديمة ← الجديدة (لازم قبل تعديل وحدة المخزن)
UPDATE bom_recipe_items l
SET unit = f.base_unit
FROM inventory_items i
JOIN foundation_items f ON f.id = i.foundation_item_id
WHERE l.inventory_item_id = i.id
  AND l.unit = i.unit
  AND i.unit IS DISTINCT FROM f.base_unit
  AND i.qty = 0 AND i.reserved_qty = 0 AND i.quarantine_qty = 0
  AND NOT EXISTS (SELECT 1 FROM stock_balances b WHERE b.item_id = i.id AND (b.qty <> 0 OR b.reserved_qty <> 0 OR b.quarantine_qty <> 0));

-- 2) الوحدة (من غير رصيد بس)
UPDATE inventory_items i
SET unit = f.base_unit, updated_at = now()
FROM foundation_items f
WHERE f.id = i.foundation_item_id
  AND i.unit IS DISTINCT FROM f.base_unit
  AND i.qty = 0 AND i.reserved_qty = 0 AND i.quarantine_qty = 0
  AND NOT EXISTS (SELECT 1 FROM stock_balances b WHERE b.item_id = i.id AND (b.qty <> 0 OR b.reserved_qty <> 0 OR b.quarantine_qty <> 0));

-- 3) الاسم والحد الأدنى
UPDATE inventory_items i
SET name = f.name,
    min_qty = CASE WHEN f.min_stock ~ '^\d+(\.\d{1,3})?$' THEN f.min_stock::numeric ELSE i.min_qty END,
    updated_at = now()
FROM foundation_items f
WHERE f.id = i.foundation_item_id
  AND (i.name IS DISTINCT FROM f.name
       OR (f.min_stock ~ '^\d+(\.\d{1,3})?$' AND i.min_qty IS DISTINCT FROM f.min_stock::numeric));

-- 4) أسماء المكوّنات في سطور الوصفات
UPDATE bom_recipe_items l
SET material_name = i.name
FROM inventory_items i
WHERE l.inventory_item_id = i.id AND i.foundation_item_id IS NOT NULL AND l.material_name IS DISTINCT FROM i.name;
