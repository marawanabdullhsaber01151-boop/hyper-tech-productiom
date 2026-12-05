// شرح الصفحة الحالية (أيقونة «؟» في الهيدر): منطق نقي. النصوص كلها مفاتيح في copy/guide3.ts (الشاشات والأزرار) وcopy/pageHelp.ts (التبويبات).
import { SCREENS, type ScreenDef } from "./guideScreens";
import { isActiveHref, type NavResponse } from "./nav";

export interface CurrentPage { pageId: string; label: string; deptLabel: string; subLabel: string }

/** الصفحة الحالية من قايمة التنقل (نفس منطق عنوان الهيدر). */
export function currentPage(nav: NavResponse | undefined, path: string): CurrentPage | null {
  if (!nav) return null;
  for (const d of nav.departments) {
    for (const s of d.subFunctions) {
      for (const p of s.pages) if (isActiveHref(path, p.href)) return { pageId: p.id, label: p.label, deptLabel: d.label, subLabel: s.label };
    }
  }
  return null;
}

/** صفحات مش في القايمة بس ليها شاشة في الدليل. */
export const PATH_SCREENS: Readonly<Record<string, string>> = { "/staff/tasks": "tasks" };

/** شاشة الدليل اللي بتشرح الصفحة (من معرّف صفحة القايمة، وإلا من المسار). */
export function screenFor(pageId: string | null, path: string): ScreenDef | null {
  if (pageId) {
    const hit = SCREENS.find((s) => s.side === "staff" && s.pages.includes(pageId));
    if (hit) return hit;
  }
  const id = PATH_SCREENS[path];
  return id ? (SCREENS.find((s) => s.id === id) ?? null) : null;
}

export interface ActiveTab { id: string; label: string }

/** التبويبات المختارة حاليًا في المحتوى (الرئيسي ثم الفرعي). بتقرا الـDOM لحظة فتح الشرح. */
export function readActiveTabs(root: ParentNode | null): ActiveTab[] {
  if (!root) return [];
  const out: ActiveTab[] = [];
  for (const el of Array.from(root.querySelectorAll<HTMLElement>('[role="tablist"] [role="tab"][aria-selected="true"]'))) {
    const id = el.getAttribute("data-tab-id");
    if (!id) continue;
    out.push({ id, label: (el.textContent ?? "").replace(/\s+/g, " ").trim() });
  }
  return out;
}

/** مفاتيح نص التبويب بالترتيب: الخاص بالشاشة ثم العام. */
export const tabHelpKeys = (screenId: string | null, tabId: string): string[] => [...(screenId ? [`ph.tab.${screenId}.${tabId}`] : []), `ph.tab.any.${tabId}`];
