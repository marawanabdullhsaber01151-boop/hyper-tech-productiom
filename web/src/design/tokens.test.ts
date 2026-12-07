import { beforeEach, describe, expect, it } from "vitest";
import { checkAll, DEFAULT_CTX, fitBrandChroma } from "./tokens/contrast";
import { contrastRatio, hexToHueChroma, oklchToSrgb, parseHex, toHex } from "./tokens/oklch";
import { applyTheme, readCachedTheme, resolveAccent, themeScope, watchThemeScope, DEFAULT_THEME } from "./theme-runtime";

describe("oklch", () => {
  it("أبيض/أسود", () => {
    expect(toHex(oklchToSrgb(1, 0, 0))).toBe("#ffffff");
    expect(contrastRatio(parseHex("#000000")!, parseHex("#ffffff")!)).toBeCloseTo(21, 0);
  });
  it("hex → hue/chroma", () => {
    const hc = hexToHueChroma("#2563eb")!;
    expect(hc.h).toBeGreaterThan(250);
    expect(hc.h).toBeLessThan(270);
    expect(hexToHueChroma("zzz")).toBeNull();
  });
});

describe("contrast", () => {
  it("كل الأزواج سليمة بالألوان الافتراضية (فاتح وغامق)", () => {
    expect(checkAll().failures).toEqual([]);
  });
  it("fitBrandChroma بيصلّح أي لون علامة", () => {
    for (let h = 0; h < 360; h += 15) {
      const c = fitBrandChroma(h, 0.27);
      expect(checkAll({ ...DEFAULT_CTX, brandHue: h, brandChroma: c }).failures).toEqual([]);
    }
  });
});

describe("theme-runtime", () => {
  beforeEach(() => localStorage.clear());
  it("بيطبّق اللون والكثافة والوضع", () => {
    const root = document.createElement("div");
    applyTheme({ accent: "teal", density: "compact", mode: "dark", radius: "sharp", fontScale: 1.1 }, root);
    expect(root.style.getPropertyValue("--brand-h")).toBe("195");
    expect(root.dataset.density).toBe("compact");
    expect(root.dataset.theme).toBe("dark");
    expect(root.style.getPropertyValue("--radius-scale")).toBe("0.4");
    expect(root.style.getPropertyValue("--font-scale")).toBe("1.1");
    expect(localStorage.getItem("hypertech-theme-mode:staff")).toBe("dark");
  });
  it("system = من غير data-theme", () => {
    const root = document.createElement("div");
    root.dataset.theme = "dark";
    applyTheme({ mode: "system" }, root);
    expect(root.dataset.theme).toBeUndefined();
  });
  it("لون غريب بيرجع للأزرق، وhex بيتقبل", () => {
    expect(resolveAccent("nope")).toEqual({ h: 262, c: 0.2 });
    expect(resolveAccent("#16a34a").h).toBeGreaterThan(130);
  });
  it("حجم الخط بيتحدّد بين 0.9 و1.25", () => {
    const root = document.createElement("div");
    applyTheme({ fontScale: 3 }, root);
    expect(root.style.getPropertyValue("--font-scale")).toBe("1.25");
    expect(DEFAULT_THEME.mode).toBe("system");
  });
});

describe("فصل ثيم السيستم عن البوابة", () => {
  beforeEach(() => localStorage.clear());
  it("النطاق من العنوان", () => {
    expect(themeScope("/v2/portal/home")).toBe("portal");
    expect(themeScope("/v2/portal")).toBe("portal");
    expect(themeScope("/v2/staff/sales")).toBe("staff");
    expect(themeScope("/v2/admin/companies")).toBe("staff");
    expect(themeScope("/v2/staff/portal-customers")).toBe("staff");
  });
  it("تغيير لون ووضع البوابة ما بيلمسش السيستم والعكس", () => {
    const a = document.createElement("div");
    const b = document.createElement("div");
    applyTheme({ accent: "green", mode: "dark" }, a, "portal");
    applyTheme({ accent: "rose", mode: "light" }, b, "staff");
    expect(readCachedTheme("portal")).toMatchObject({ accent: "green", mode: "dark" });
    expect(readCachedTheme("staff")).toMatchObject({ accent: "rose", mode: "light" });
    applyTheme({ mode: "light" }, a, "portal");
    expect(readCachedTheme("staff").mode).toBe("light");
    applyTheme({ accent: "violet" }, b, "staff");
    expect(readCachedTheme("portal").accent).toBe("green");
  });
  it("المفتاح القديم المشترك بذرة أولية بس: بعد أول حفظ كل نطاق لوحده", () => {
    localStorage.setItem("hypertech-theme-v2", JSON.stringify({ accent: "teal", mode: "dark" }));
    expect(readCachedTheme("portal")).toMatchObject({ accent: "teal", mode: "dark" });
    expect(readCachedTheme("staff")).toMatchObject({ accent: "teal", mode: "dark" });
    applyTheme({ accent: "orange", mode: "light" }, document.createElement("div"), "portal");
    expect(readCachedTheme("staff")).toMatchObject({ accent: "teal", mode: "dark" });
    expect(readCachedTheme("portal")).toMatchObject({ accent: "orange", mode: "light" });
  });
  it("مفيش كتابة على المفاتيح القديمة المشتركة", () => {
    applyTheme({ accent: "rose", mode: "dark" }, document.createElement("div"), "portal");
    expect(localStorage.getItem("hypertech-theme-v2")).toBeNull();
    expect(localStorage.getItem("hypertech-theme-mode")).toBeNull();
  });
  it("الانتقال بين السيستم والبوابة بيرجّع ثيم النطاق الجديد", () => {
    localStorage.setItem("hypertech-theme-v3:staff", JSON.stringify({ accent: "blue", mode: "light" }));
    localStorage.setItem("hypertech-theme-v3:portal", JSON.stringify({ accent: "green", mode: "dark" }));
    history.replaceState(null, "", "/v2/staff");
    applyTheme({});
    const stop = watchThemeScope();
    history.replaceState(null, "", "/v2/portal/home");
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(document.documentElement.dataset.theme).toBe("dark");
    history.replaceState(null, "", "/v2/staff");
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(document.documentElement.dataset.theme).toBe("light");
    stop();
  });
});
