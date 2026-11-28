// تشغيل اختبارات الواجهة مع إعادة تلقائية (حد أقصى 3 مرات) لملفات الـworker اللي ما بدأش بس. المنطق في testWebCore.mjs.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { shouldRetry } from "./testWebCore.mjs";

const require = createRequire(import.meta.url);
const vitestBin = path.join(path.dirname(require.resolve("vitest/package.json")), "vitest.mjs");
const MAX_RETRIES = 3;

function run(files) {
  return new Promise((resolve) => {
    const args = [vitestBin, "run", "--config", "web/vitest.config.ts", ...files];
    const child = spawn(process.execPath, args, { stdio: ["inherit", "pipe", "pipe"] });
    let buf = "";
    const take = (d, sink) => { const s = d.toString(); buf += s; sink.write(s); };
    child.stdout.on("data", (d) => take(d, process.stdout));
    child.stderr.on("data", (d) => take(d, process.stderr));
    child.on("close", (code) => resolve({ code: code ?? 1, output: buf }));
  });
}

let files = [];
for (let attempt = 0; ; attempt++) {
  const { code, output } = await run(files);
  if (code === 0) process.exit(0);
  const again = shouldRetry(output, code);
  if (!again.length || attempt >= MAX_RETRIES) process.exit(code);
  console.error(`\n⟳ إعادة تشغيل ${again.length} ملف ما بدأش الـworker بتاعه (محاولة ${attempt + 1}/${MAX_RETRIES}): ${again.join(", ")}\n`);
  files = again;
}
