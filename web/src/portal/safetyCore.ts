// إشعارات السلامة في البوابة (59): النوع ومنطق نقي صغير (بيتحمّل مع الرئيسية، فمايتحطش فيه حاجة تقيلة).
export interface PortalNotice {
  id: number; lot: string; kind: "recall" | "safety" | "info"; title: string; body: string; actionRequired: string | null; orderNumbers: string[];
  state: "acknowledged" | "pending" | "overdue"; notifiedAt: string; ackDueAt: string; ackedAt: string | null; ackedBy: string | null;
}

/** عدد إشعارات السلامة اللي لسه محتاجة إقرار. */
export const pendingNotices = (items: readonly Pick<PortalNotice, "state">[]): number => items.filter((n) => n.state !== "acknowledged").length;

/** فاصلة عربية بالـescape (مفيش حروف عربية ثابتة في ts/tsx). */
export const joinList = (xs: readonly string[]): string => xs.join("\u060C ");
