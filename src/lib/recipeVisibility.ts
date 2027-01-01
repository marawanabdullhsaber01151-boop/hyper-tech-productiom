/** @format */
// W6: وصفة المنتج الوسيط (تحت التشغيل) داخلية: مابتظهرش في كتالوج البوابة ولا بتتضاف لسلة أو قايمة أمنيات أو طلب عميل.
// القاعدة مكتوبة مرة واحدة هنا، وكل مسار بوابة بيستخدمها (واختبار ثابت بيتأكد إن كل مسار فيه).
import { sql } from "drizzle-orm";
import { bomRecipesTable } from "../db/schema";
import { WIP_ITEM_TYPE } from "./orderIntakeCore";

/** شرط SQL: الوصفة معلّمة «يظهر في البوابة» (ADR 0091) ومش لمنتج وسيط. الوصفة غير المربوطة بصنف (قديمة) بتفضل متاحة. */
export const recipeSellableToCustomer = () =>
  sql`${bomRecipesTable.portalVisible} and not exists (select 1 from foundation_items fi where fi.id = ${bomRecipesTable.foundationItemId} and fi.item_type = ${WIP_ITEM_TYPE})`;
