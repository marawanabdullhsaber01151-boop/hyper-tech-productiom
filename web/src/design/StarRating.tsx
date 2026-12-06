import "./StarRating.css";

const STARS = [1, 2, 3, 4, 5] as const;

/** عرض نجوم للقراءة بس. النص البديل بييجي من المتصل (مثلًا «4 من 5»). */
export function StarsView({ value, label, size = "md" }: { value: number; label: string; size?: "sm" | "md" }) {
  return (
    <span class={`stars stars--${size}`} role="img" aria-label={label}>
      {STARS.map((n) => (
        <span key={n} class={n <= Math.round(value) ? "stars__s is-on" : "stars__s"} aria-hidden="true">★</span>
      ))}
    </span>
  );
}

interface InputProps { value: number; onChange: (n: number) => void; label: string; starLabel: (n: number) => string; disabled?: boolean }

/** اختيار نجوم: مجموعة radio بتتحرك بالأسهم (إتاحة كاملة بالكيبورد وقارئ الشاشة). */
export function StarRating({ value, onChange, label, starLabel, disabled }: InputProps) {
  const move = (e: KeyboardEvent, n: number) => {
    // الأسهم بتتبدّل في الاتجاه العربي: اليمين = أقل، اليسار = أكتر (بنقبل الأربع أسهم عشان ماحدش يتلخبط)
    const up = e.key === "ArrowLeft" || e.key === "ArrowUp";
    const down = e.key === "ArrowRight" || e.key === "ArrowDown";
    if (!up && !down) return;
    e.preventDefault();
    const next = Math.min(5, Math.max(1, n + (up ? 1 : -1)));
    onChange(next);
    ((e.currentTarget as HTMLElement).parentElement?.querySelector(`[data-star="${next}"]`) as HTMLElement | null)?.focus();
  };
  return (
    <div class="stars stars--input" role="radiogroup" aria-label={label}>
      {STARS.map((n) => (
        <button
          key={n}
          type="button"
          role="radio"
          data-star={n}
          aria-checked={value === n}
          aria-label={starLabel(n)}
          tabIndex={value === n || (value === 0 && n === 1) ? 0 : -1}
          disabled={disabled}
          class={n <= value ? "stars__s is-on" : "stars__s"}
          onClick={() => onChange(n)}
          onKeyDown={(e) => move(e, n)}
        >
          ★
        </button>
      ))}
    </div>
  );
}
