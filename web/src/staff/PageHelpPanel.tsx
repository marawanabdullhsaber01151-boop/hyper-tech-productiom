import "../copy/guide3";
import "../copy/pageHelp";
import { useMemo } from "preact/hooks";
import { navigate } from "../app/router";
import { t, type CopyKey } from "../copy";
import { Button, Drawer } from "../design/components";
import { currentPage, readActiveTabs, screenFor, tabHelpKeys } from "./pageHelpCore";
import type { NavResponse } from "./nav";
import "./PageHelp.css";

const k = (key: string) => key as CopyKey;
const has = (key: string) => t(k(key)) !== key;

/** شرح الصفحة: بتعمل إيه، التبويب اللي واقف عليه، وأزرارها. بيتبني من دليل النظام نفسه عشان مايتفرقش عنه. */
export function PageHelpPanel({ open, onClose, nav, path }: { open: boolean; onClose: () => void; nav?: NavResponse; path: string }) {
  const page = currentPage(nav, path);
  const screen = screenFor(page?.pageId ?? null, path);
  // التبويبات بتتقرا لحظة الفتح (الـDOM بتاع الصفحة، مش بتاع الدرج)
  const tabs = useMemo(() => (open ? readActiveTabs(document.querySelector("main")) : []), [open, path]);
  const title = page?.label ?? (screen ? t(k(`guide.sc.${screen.id}.t`)) : t("ph.thisPage"));

  const tabBlocks = tabs.map((tab) => {
    const keys = tabHelpKeys(screen?.id ?? null, tab.id);
    const hit = keys.find(has);
    return { tab, text: hit ? t(k(hit)) : t("ph.tab.generic", { tab: tab.label }) };
  });

  return (
    <Drawer open={open} onClose={onClose} title={title} description={page ? `${page.deptLabel} › ${page.subLabel}` : undefined}>
      <div class="ph">
        <section class="ph-block" aria-labelledby="ph-what">
          <h3 id="ph-what" class="ph-h">{t("ph.what")}</h3>
          <p class="ph-p">{screen ? t(k(`guide.sc.${screen.id}.d`)) : t("ph.generic", { dept: page?.deptLabel ?? "" })}</p>
        </section>
        {tabBlocks.map(({ tab, text }, i) => (
          <section key={tab.id} class="ph-block ph-tab" aria-label={tab.label}>
            <h3 class="ph-h">{i === 0 ? t("ph.tab.now") : t("ph.tab.sub")}: <span class="ph-chip">{tab.label}</span></h3>
            <p class="ph-p">{text}</p>
          </section>
        ))}
        {screen && screen.buttons.length ? (
          <section class="ph-block" aria-labelledby="ph-btn">
            <h3 id="ph-btn" class="ph-h">{t("ph.buttons")}</h3>
            <ul class="ph-list">
              {screen.buttons.map((b) => (
                <li key={b.id} class="ph-item">
                  <strong class="ph-btn">{t(k(`guide.sc.${screen.id}.b.${b.id}.l`))}</strong>
                  <span>{t(k(`guide.sc.${screen.id}.b.${b.id}.e`))}</span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        <footer class="ph-foot">
          <p class="ph-muted">{t("ph.tip")}</p>
          <Button variant="secondary" onClick={() => { onClose(); navigate("/staff/guide"); }}>{t("ph.fullGuide")}</Button>
        </footer>
      </div>
    </Drawer>
  );
}
