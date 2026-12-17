import { describe, expect, it } from "vitest";
import { isRecipeItemType, isWipType, kindChangeBlocked } from "./wipCore";

describe("قواعد المنتج الوسيط", () => {
  it("الوصفة للتام والوسيط بس", () => {
    expect(isRecipeItemType("finished_good")).toBe(true);
    expect(isRecipeItemType("wip")).toBe(true);
    expect(isRecipeItemType("raw_material")).toBe(false);
    expect(isRecipeItemType(null)).toBe(false);
    expect(isWipType("wip")).toBe(true);
  });
  it("تحويل الوصفة بين تام ووسيط ممنوع لو اتستخدمت بس", () => {
    expect(kindChangeBlocked("finished_good", "wip", true)).toBe(true);
    expect(kindChangeBlocked("wip", "finished_good", true)).toBe(true);
    expect(kindChangeBlocked("wip", "wip", true)).toBe(false);
    expect(kindChangeBlocked("finished_good", "wip", false)).toBe(false);
  });
});
