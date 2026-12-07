/**
 * يطبّق إعدادات الثيم (لون العلامة، الاستدارة، الكثافة، حجم الخط، فاتح/غامق)
 * على <html> من غير وميض.
 *
 * السيستم (الموظفين والإدارة) والبوابة (العملاء) تطبيقين على نفس الدومين، فلازم كل واحد له ثيم مستقل:
 * مفاتيح التخزين بتتقسم بالنطاق (staff | portal)، فتغيير لون أو وضع فاتح/غامق في واحد ما بيلمسش التاني.
 * المفاتيح القديمة (من غير نطاق) بتتقري مرة واحدة بس كبذرة أولية لحد ما كل نطاق يحفظ اختياره.
 */
import { fitBrandChroma } from "./tokens/contrast";
import { t, type CopyKey } from "../copy";
import { hexToHueChroma } from "./tokens/oklch";

export type ThemeMode = "light" | "dark" | "system";
export type Density = "cozy" | "compact";
export type Radius = "sharp" | "soft" | "round";

export interface ThemeSettings {
  accent: string; // preset name or #hex
  mode: ThemeMode;
  radius: Radius;
  density: Density;
  fontScale: number;
  tone: "warm" | "cool";
}

export const BRAND_PRESETS: Record<string, { h: number; c: number }> = {
  blue: { h: 262, c: 0.2 },
  teal: { h: 195, c: 0.12 },
  green: { h: 152, c: 0.14 },
  orange: { h: 50, c: 0.17 },
  rose: { h: 0, c: 0.2 },
  violet: { h: 295, c: 0.2 },
  slate: { h: 255, c: 0.04 },
};

export const DEFAULT_THEME: ThemeSettings = {
  accent: "blue",
  mode: "system",
  radius: "soft",
  density: "cozy",
  fontScale: 1,
  tone: "warm",
};

const RADIUS_SCALE: Record<Radius, number> = { sharp: 0.4, soft: 1, round: 1.5 };
export type ThemeScope = "staff" | "portal";
/** المفاتيح القديمة المشتركة (قبل الفصل): بذرة أولية للقراءة بس، ومابنكتبش عليها تاني. */
const LEGACY_MODE_KEY = "hypertech-theme-mode";
const LEGACY_CACHE_KEY = "hypertech-theme-v2";
const modeKey = (scope: ThemeScope) => `hypertech-theme-mode:${scope}`;
const cacheKey = (scope: ThemeScope) => `hypertech-theme-v3:${scope}`;

/** النطاق من العنوان: /v2/portal/* = البوابة، أي حاجة تانية = السيستم. */
export function themeScope(pathname: string = typeof location === "undefined" ? "" : location.pathname): ThemeScope {
  return /^\/v2\/portal(\/|$)/.test(pathname) ? "portal" : "staff";
}

/** اسم اللون بالعربي من copy/ar.ts */
export const accentLabel = (k: string) => t(`accent.${k}` as CopyKey);

export function resolveAccent(accent: string): { h: number; c: number } {
  const preset = BRAND_PRESETS[accent];
  if (preset) return { h: preset.h, c: preset.c };
  const fromHex = hexToHueChroma(accent);
  if (fromHex) return fromHex;
  const d = BRAND_PRESETS.blue!;
  return { h: d.h, c: d.c };
}

function safeGet(k: string): string | null {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
function safeSet(k: string, v: string) {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* خاص/ممنوع — عادي */
  }
}

export function applyTheme(partial: Partial<ThemeSettings> = {}, root: HTMLElement = document.documentElement, scope: ThemeScope = themeScope()): ThemeSettings {
  const t: ThemeSettings = { ...DEFAULT_THEME, ...readCachedTheme(scope), ...partial };
  const { h, c } = resolveAccent(t.accent);
  // الكروما بتتقلّل تلقائي لو لون الشركة مش بيحقق تباين كفاية
  const fitted = fitBrandChroma(h, c);
  root.style.setProperty("--brand-h", String(Math.round(h * 10) / 10));
  root.style.setProperty("--brand-c", String(Math.round(fitted * 1000) / 1000));
  root.style.setProperty("--radius-scale", String(RADIUS_SCALE[t.radius] ?? 1));
  root.style.setProperty("--font-scale", String(Math.min(1.25, Math.max(0.9, t.fontScale))));
  root.dataset.density = t.density;
  if (t.tone === "cool") root.dataset.tone = "cool";
  else delete root.dataset.tone;
  if (t.mode === "system") delete root.dataset.theme;
  else root.dataset.theme = t.mode;
  safeSet(cacheKey(scope), JSON.stringify(t));
  if (t.mode !== "system") safeSet(modeKey(scope), t.mode);
  appliedScope = scope;
  return t;
}

export function readCachedTheme(scope: ThemeScope = themeScope()): Partial<ThemeSettings> {
  const parse = (raw: string | null): Partial<ThemeSettings> | null => {
    if (!raw) return null;
    try {
      const v = JSON.parse(raw) as unknown;
      return v && typeof v === "object" ? (v as Partial<ThemeSettings>) : null;
    } catch {
      return null;
    }
  };
  const own = parse(safeGet(cacheKey(scope)));
  // نطاق لسه ما اتحفظش له اختيار: نبدأ من القديم المشترك مرة واحدة (وبعدها كل نطاق لوحده).
  const cached: Partial<ThemeSettings> = own ?? parse(safeGet(LEGACY_CACHE_KEY)) ?? {};
  const mode = safeGet(modeKey(scope)) ?? (own ? null : safeGet(LEGACY_MODE_KEY));
  if (!cached.mode && (mode === "light" || mode === "dark")) cached.mode = mode;
  return cached;
}

let appliedScope: ThemeScope | null = null;

/** السيستم والبوابة بيتنقلوا لبعض من غير reload: لما النطاق يتغيّر نرجّع ثيم النطاق الجديد بدل ما نسيب ثيم القديم. */
export function watchThemeScope(): () => void {
  const h = () => {
    const now = themeScope();
    if (appliedScope !== null && now !== appliedScope) applyTheme({}, document.documentElement, now);
  };
  window.addEventListener("popstate", h);
  return () => window.removeEventListener("popstate", h);
}

/** يتنادى أول حاجة في main.tsx (والـ gallery) قبل أول رسم. */
export function bootTheme() {
  applyTheme({});
}

/** يجيب ثيم الشركة من السيرفر ويطبّقه. الفشل مش بيكسر الصفحة. */
export async function syncThemeFromServer(fetcher: () => Promise<Partial<ThemeSettings>>) {
  try {
    applyTheme(await fetcher());
  } catch {
    /* نكمّل بالمخزّن */
  }
}
