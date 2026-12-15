// lesson:L2
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { joinList as portalJoin } from "./portal/safetyCore";
import { joinList as staffJoin } from "./staff/safetyNoticesCore";

describe("فاصل القوايم في شاشات السلامة", () => {
  it("بالـescape مش حرف عربي ثابت (وإلا lint-web يوقع الـbuild)", () => {
    for (const f of ["./portal/screens/SafetyNotices.tsx", "./staff/SafetyNotices.tsx"]) {
      expect(readFileSync(new URL(f, import.meta.url), "utf8")).not.toMatch(/join\("[^"]*[؀-ۿ]/);
    }
    expect(portalJoin(["PO-1", "PO-2"])).toBe("PO-1، PO-2");
    expect(staffJoin(["A"])).toBe("A");
  });
});
