// A temp folder of a test, removed when the test process ends, whether its tests passed, failed or threw. A test that needs
// a folder takes it from here and never calls mkdtempSync itself (test/temp-folders.test.js): a folder left behind holds a
// copy of the Worker, and a full run made hundreds of megabytes of them.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const made = [];
process.on("exit", () => {
  for (const dir of made) try { rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch { /* still open: nothing more to do at exit */ }
});
export function ownTempDir(name) {
  const dir = mkdtempSync(join(tmpdir(), name));
  made.push(dir);
  return dir;
}
