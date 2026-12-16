// Stand-ins for the copy guard (copyId, copyGuard): the copy's id is its COPY_ID setting, and the guard says ok.
// Exports only.
export const copyId = (env) => env.COPY_ID ?? null;
export const copyGuard = async () => ({ ok: true });
export const guard = { copyId, copyGuard };
