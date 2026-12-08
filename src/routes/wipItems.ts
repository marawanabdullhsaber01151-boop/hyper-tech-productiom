/** @format */
// بيانات المنتج الوسيط (W7-2): GET /wip-items. قراءة تجميعية بس؛ الإنشاء والتعديل بيفضلوا على /foundation/items (نوع «wip»).
// لكل وسيط: رصيده في مخزن تحت التشغيل، عدد وصفاته الفعّالة، وعدد الوصفات التامة الفعّالة اللي بتستهلكه. من غير أي سعر.
import { Router } from "express";
import type { NextFunction, Request, Response } from "express";
import { sql } from "drizzle-orm";
import { db } from "../db";
import { requireAuth, requireRole } from "../middleware/auth";
import { ACCESS } from "../lib/accessRegistry";
import { nextWipCode, toWipRow, type WipItemRaw } from "../lib/wipItemsCore";

const router = Router();

router.get("/wip-items", requireAuth, requireRole(...ACCESS.productionWorkflowRead), async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const result = (await db.execute(sql`
      select f.id, f.code, f.name, f.base_unit as "baseUnit", f.active, f.min_stock as "minStock",
             inv.id as "inventoryItemId", inv.qty as qty,
             (select count(*) from bom_recipes r where r.foundation_item_id = f.id and r.is_active) as recipes,
             (select count(distinct r2.id)
                from bom_recipe_items i
                join bom_recipes r2 on r2.id = i.recipe_id and r2.is_active
                join foundation_items rf on rf.id = r2.foundation_item_id and rf.item_type = 'finished_good'
               where inv.id is not null and i.inventory_item_id = inv.id) as "usedIn"
        from foundation_items f
        left join lateral (select id, qty from inventory_items where foundation_item_id = f.id order by (category = 'wip') desc, id limit 1) inv on true
       where f.item_type = 'wip'
       order by f.code`)) as unknown as { rows: WipItemRaw[] };
    const items = result.rows.map(toWipRow);
    res.json({ data: { items, nextCode: nextWipCode(items.map((i) => i.code)) } });
  } catch (err) {
    next(err);
  }
});

export default router;
