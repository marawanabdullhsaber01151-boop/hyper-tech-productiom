import { describe, expect, it } from "vitest";
import { lengthsToText, parseLengths } from "./recipePortalCore";

describe("recipePortalCore", () => {
  it("بيفهم الفواصل العربية والإنجليزية ويرتّب ويشيل التكرار", () => {
    expect(parseLengths("5، 1.5 , 3;3.0")).toEqual({ ok: true, lengths: ["1.5", "3", "5"] });
    expect(parseLengths("")).toEqual({ ok: true, lengths: [] });
  });
  it("بيرفض الصفر والسالب والنص وأكتر من 3 خانات", () => {
    for (const bad of ["0", "-1", "abc", "1.2345", "1e3"]) expect(parseLengths(bad)).toEqual({ ok: false, bad });
  });
  it("عرض الأطوال المحفوظة", () => {
    expect(lengthsToText(["1.500", "3.000"])).toBe("1.5، 3");
  });
});
