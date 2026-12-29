import "../copy/production";
import { useEffect, useRef, useState } from "preact/hooks";
import { api } from "../admin/api";
import { useQuery } from "../api/hooks";
import { ApiError } from "../api/client";
import { t } from "../copy";
import { Button, EmptyState, Field, InlineAlert, Input, Select, StatusPill } from "../design/components";
import { formatNumber } from "../lib/format";
import { normalizeScan, sumReceived, toneOfError, type Carton, type ScanEntry, type Tally } from "./cartonCore";
import type { WhItem } from "./warehousesCore";
import "./Production.css";

interface RecvDto { carton: Carton; tally: Tally }
interface Detector { detect: (src: HTMLVideoElement) => Promise<Array<{ rawValue: string }>> }
const TONE = { ok: "success", dup: "warn", bad: "danger" } as const;
let seq = 0;

/** استلام الكراتين بمسح QR: ماسح كيبورد (أو كاميرا لو المتصفح بيدعم BarcodeDetector). كل مسحة تتسجّل لوحدها. */
export function CartonReceive() {
  const whs = useQuery((signal) => api.get<{ items: WhItem[] }>("/warehouses", { signal }).catch(() => ({ items: [] as WhItem[] })), []);
  const options = (whs.data?.items ?? []).filter((w) => w.active && (w.kind === "finished" || w.kind === "wip"));
  const [wh, setWh] = useState("");
  const [text, setText] = useState("");
  const [log, setLog] = useState<ScanEntry[]>([]);
  const [orderLine, setOrderLine] = useState("");
  const [cam, setCam] = useState(false);
  const [camMsg, setCamMsg] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const busy = useRef(false);
  const last = useRef({ raw: "", at: 0 });
  const whRef = useRef(wh);
  whRef.current = wh;
  const sum = sumReceived(log);

  const submit = async (rawIn: string) => {
    const raw = normalizeScan(rawIn);
    if (!raw || !whRef.current || busy.current) return;
    const now = Date.now();
    if (last.current.raw === raw && now - last.current.at < 2500) return; // الكاميرا بتقرا نفس الاستيكر كذا مرة
    last.current = { raw, at: now };
    busy.current = true;
    try {
      const r = await api.post<RecvDto>("/cartons/receive", { scan: raw, warehouseId: Number(whRef.current) });
      setLog((l) => [{ id: ++seq, raw, tone: "ok" as const, code: r.carton.cartonCode, message: t("prd.ct.recv.ok"), orderNumber: r.carton.orderNumber, qty: r.carton.qty }, ...l].slice(0, 100));
      setOrderLine(t("prd.ct.recv.orderTally", { no: r.carton.orderNumber, r: formatNumber(r.tally.receivedPieces), p: formatNumber(r.tally.packedPieces) }));
    } catch (e) {
      const code = e instanceof ApiError ? e.code : "";
      const msg = e instanceof Error ? e.message : t("prd.ct.recv.bad");
      setLog((l) => [{ id: ++seq, raw, tone: toneOfError(code), code: raw.split(".")[0] ?? raw, message: msg }, ...l].slice(0, 100));
    } finally { busy.current = false; input.current?.focus(); }
  };

  useEffect(() => { input.current?.focus(); }, [wh]);
  useEffect(() => {
    if (!cam) return;
    const Det = (globalThis as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => Detector }).BarcodeDetector;
    if (!Det || !navigator.mediaDevices?.getUserMedia) { setCamMsg(t("prd.ct.recv.noCamera")); setCam(false); return; }
    let stop = false;
    let stream: MediaStream | null = null;
    const det = new Det({ formats: ["qr_code"] });
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        const v = video.current;
        if (!v) return;
        v.srcObject = stream;
        await v.play();
        const tick = async () => {
          if (stop) return;
          try { for (const b of await det.detect(v)) await submit(b.rawValue); } catch { /* إطار مش جاهز */ }
          setTimeout(() => void tick(), 350);
        };
        void tick();
      } catch { setCamMsg(t("prd.ct.recv.noCamera")); setCam(false); }
    })();
    return () => { stop = true; stream?.getTracks().forEach((x) => x.stop()); };
  }, [cam]);

  return (
    <div class="ad-page prd-my">
      <h1 class="ad-title">{t("prd.ct.recv.title")}</h1>
      <p class="prd-muted">{t("prd.ct.recv.sub")}</p>
      <Field label={t("prd.ct.recv.wh")} required>
        <Select aria-label={t("prd.ct.recv.wh")} value={wh} options={[{ value: "", label: t("prd.ct.recv.pick") }, ...options.map((w) => ({ value: String(w.id), label: w.name }))]} onChange={(e) => setWh((e.currentTarget as HTMLSelectElement).value)} />
      </Field>
      {whs.data && options.length === 0 ? <InlineAlert tone="warn">{t("prd.ct.recv.noWh")}</InlineAlert> : null}
      <Field label={t("prd.ct.recv.scan")}>
        <Input
          ref={input}
          dir="ltr"
          autoComplete="off"
          disabled={!wh}
          value={text}
          onInput={(e) => setText((e.target as HTMLInputElement).value)}
          onKeyDown={(e: KeyboardEvent) => { if (e.key === "Enter") { e.preventDefault(); const v = text; setText(""); void submit(v); } }}
        />
      </Field>
      <div class="prd-toolbar"><Button variant="secondary" disabled={!wh} onClick={() => { setCamMsg(""); setCam(!cam); }}>{cam ? t("prd.ct.recv.cameraStop") : t("prd.ct.recv.camera")}</Button></div>
      {camMsg ? <InlineAlert tone="warn">{camMsg}</InlineAlert> : null}
      {cam ? <video ref={video} class="prd-ct-video" playsInline muted /> : null}
      <p class="prd-muted">{t("prd.ct.recv.sum", { c: formatNumber(sum.cartons), p: formatNumber(sum.pieces) })}</p>
      {orderLine ? <p class="prd-muted">{orderLine}</p> : null}
      <h2 class="prd-my-sec__title">{t("prd.ct.recv.log")}</h2>
      {log.length === 0 ? <EmptyState title={t("prd.ct.recv.empty")} compact /> : (
        <ul class="prd-ho-list">
          {log.map((e) => (
            <li key={e.id}>
              <span><strong dir="ltr">{e.code}</strong> {e.orderNumber ? `| ${e.orderNumber}` : ""} {e.qty ? `| ${formatNumber(Number(e.qty))}` : ""} | {e.message}</span>
              <StatusPill tone={TONE[e.tone]}>{t(`prd.ct.recv.${e.tone}` as "prd.ct.recv.ok")}</StatusPill>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
