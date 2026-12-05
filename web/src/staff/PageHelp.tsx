import { useState } from "preact/hooks";
import type { ComponentType } from "preact";
import { t } from "../copy";
import { IconButton } from "../design/components";
import { HelpGlyph } from "../design/HelpGlyph";
import type { NavResponse } from "./nav";

type PanelProps = { open: boolean; onClose: () => void; nav?: NavResponse; path: string };

/** أيقونة «؟» في الهيدر: بتفتح شرح الصفحة (والتبويب اللي واقف عليه). الشرح نفسه بيتحمّل بالكسل أول مرة بس. */
export function PageHelp({ nav, path }: { nav?: NavResponse; path: string }) {
  const [open, setOpen] = useState(false);
  const [Panel, setPanel] = useState<ComponentType<PanelProps> | null>(null);
  const show = () => {
    setOpen(true);
    if (!Panel) void import("./PageHelpPanel").then((m) => setPanel(() => m.PageHelpPanel));
  };
  return (
    <>
      <IconButton class="st-header__help" icon={HelpGlyph} label={t("ph.open")} aria-haspopup="dialog" onClick={show} />
      {Panel ? <Panel open={open} onClose={() => setOpen(false)} nav={nav} path={path} /> : null}
    </>
  );
}
