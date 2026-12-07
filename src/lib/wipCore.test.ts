import { describe, expect, it } from "vitest";
import { isRecipeItemType, isWipType, kindChangeBlocked, wipLineError } from "./wipCore";

describe("قواعد المنتج الوسيط", () => {
  it("الوصفة للتام والوسيط بس", () => {
    expect(isRecipeItemType("finished_good")).toBe(true);
    expect(isRecipeItemType("wip")).toBe(true);
    expect(isRecipeItemType("raw_material")).toBe(false);
    expect(isRecipeItemType(null)).toBe(false);
    expect(isWipType("wip")).toBe(true);
  });
  it("وسيط جوه وسيط ممنوع، والتام ياخد وسيط عادي", () => {
    expect(wipLineError("wip", ["raw_material", "wip"])).toBe("WIP_IN_WIP");
    expect(wipLineError("wip", ["raw_material", null])).toBeNull();
    expect(wipLineError("finished_good", ["wip", "raw_material"])).toBeNull();
  });
  it("تحويل الوصفة بين تام ووسيط ممنوع لو اتستخدمت بس", () => {
    expect(kindChangeBlocked("finished_good", "wip", true)).toBe(true);
    expect(kindChangeBlocked("wip", "finished_good", true)).toBe(true);
    expect(kindChangeBlocked("wip", "wip", true)).toBe(false);
    expect(kindChangeBlocked("finished_good", "wip", false)).toBe(false);
  });
});
