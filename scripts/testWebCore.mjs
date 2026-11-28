// منطق نقي لإعادة تشغيل ملفات اختبار الواجهة اللي الـworker بتاعها ما بدأش (مش اللي فشلت اختباراتها).
// السبب: على ويندوز/runner بطيء، بدء thread جديد أحيانًا بيعدّي 60 ثانية ("Timeout waiting for worker to respond").
// ده فشل بيئة مش فشل كود، فبنعيد الملفات دي بس. أي اختبار فشل فعلًا بيفضل فشل ومابيتعادش.

const ANSI = /\u001b\[[0-9;]*m/g;

/** ملفات اتعطّل بدء الـworker بتاعها (مسارات كما ظهرت في المخرج). */
export function startFailures(output) {
  const text = String(output).replace(ANSI, "");
  const out = new Set();
  for (const m of text.matchAll(/Failed to start (?:threads|forks|vmThreads|vmForks) worker for test files (.+?)\.(?:\r?\n|$)/g)) {
    for (const f of m[1].split(/,\s*/)) if (f.trim()) out.add(f.trim());
  }
  return [...out];
}

/** فيه اختبار فشل فعلًا (مش مجرد worker ما بدأش)؟ */
export function hasRealFailures(output) {
  const text = String(output).replace(ANSI, "");
  if (/^\s*Tests\s+.*\b\d+ failed\b/m.test(text)) return true;
  if (/^\s*Test Files\s+.*\b\d+ failed\b/m.test(text)) return true;
  if (/\bFAIL\b\s/.test(text)) return true;
  // أي خطأ غير معالج مش من نوع بدء الـworker يبقى حقيقي
  const errs = text.split(/Unhandled Error/).slice(1);
  return errs.some((e) => !/Failed to start (?:threads|forks|vmThreads|vmForks) worker/.test(e.slice(0, 600)));
}

/** هل نعيد؟ لازم فيه ملفات worker ما بدأش، ومفيش فشل حقيقي. */
export function shouldRetry(output, exitCode) {
  if (exitCode === 0) return [];
  if (hasRealFailures(output)) return [];
  return startFailures(output);
}
