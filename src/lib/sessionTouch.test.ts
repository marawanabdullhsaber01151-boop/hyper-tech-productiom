/** @format */

import { describe, expect, it } from "vitest";
import { SESSION_TOUCH_INTERVAL_MS, shouldTouchSession } from "./sessionTouch";

const now = new Date("2026-10-17T10:00:00.000Z");

describe("shouldTouchSession", () => {
  it("بيحدّث لو مفيش قيمة سابقة", () => {
    expect(shouldTouchSession(null, now)).toBe(true);
    expect(shouldTouchSession(undefined, now)).toBe(true);
  });
  it("ما بيحدّثش لو آخر تحديث أحدث من دقيقة", () => {
    expect(shouldTouchSession(new Date(now.getTime() - 5_000), now)).toBe(false);
    expect(shouldTouchSession(new Date(now.getTime() - (SESSION_TOUCH_INTERVAL_MS - 1)), now)).toBe(false);
  });
  it("بيحدّث عند الدقيقة أو بعدها", () => {
    expect(shouldTouchSession(new Date(now.getTime() - SESSION_TOUCH_INTERVAL_MS), now)).toBe(true);
    expect(shouldTouchSession(new Date(now.getTime() - 3_600_000), now)).toBe(true);
  });
  it("بيحدّث لو القيمة المخزنة في المستقبل (انحراف ساعة)", () => {
    expect(shouldTouchSession(new Date(now.getTime() + 10_000), now)).toBe(true);
  });
});

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
describe("جلسة البوابة: تهدئة آخر نشاط (جذر ERR على unread-count)", () => {
  const src = readFileSync(resolve(process.cwd(), "src/middleware/portal-auth.ts"), "utf8");
  const fn = src.slice(src.indexOf("async findAndTouch"), src.indexOf("async revokeSession"));
  it("التحديث مشروط بـshouldTouchSession (مش مع كل طلب)", () => {
    expect(fn).toContain("shouldTouchSession(match.session.lastActiveAt, now)");
    expect(fn.indexOf("shouldTouchSession")).toBeLessThan(fn.indexOf(".update(portalSessionsTable)"));
  });
  it("فشل تحديث آخر نشاط مايفشّلش الطلب (try/catch + تسجيل)", () => {
    expect(fn).toMatch(/try \{[\s\S]*\.update\(portalSessionsTable\)[\s\S]*\} catch \(error\)/);
    expect(fn).toContain("logger.warn(");
  });
  it("لسه بيقفل سباق الإلغاء: لو التحديث الشرطي ماطلعش صف = null", () => {
    expect(fn).toContain("if (!touched) return null;");
    expect(fn).toContain("isNull(portalSessionsTable.revokedAt)");
  });
});
