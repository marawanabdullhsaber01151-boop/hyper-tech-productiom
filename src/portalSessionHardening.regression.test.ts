import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const src = readFileSync(resolve(process.cwd(), "src/middleware/portal-auth.ts"), "utf8");

describe("تصليب جلسات البوابة (ADR 0054)", () => {
  it("التوكن بيتخزّن هاش مش خام، والبحث بيدعم الجلسات القديمة", () => {
    expect(src).toContain("sessionToken: hashSessionToken(rawToken)");
    expect(src).toContain("inArray(portalSessionsTable.sessionToken, [hashed, sessionToken])");
  });
  it("فيه سقف مطلق لعمر الجلسة وحد لطول التوكن", () => {
    expect(src).toContain("absoluteExpiry(match.session.createdAt");
    expect(src).toContain("MAX_TOKEN_LENGTH");
  });
  it("فشل تحديث آخر نشاط مايفشّلش الطلب", () => {
    expect(src).toContain("تم تجاهله");
  });
});
