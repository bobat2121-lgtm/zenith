// Who is asking. A copy is named by its service binding (ctx.props.copy) and proves it with its token, whose
// SHA-256 must be that copy's active row. Both must hold; anything else is null, with no reason given.
const COPY_ID = /^a[0-9]{2}$/;
const TOKEN_MAX = 512;

export async function sha256Hex(text) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function whoAsks(env, props, token) {
  const copy = props?.copy;
  if (typeof copy !== "string" || !COPY_ID.test(copy)) return null;
  if (typeof token !== "string" || !token || token.length > TOKEN_MAX) return null;
  const row = await env.DB.prepare("SELECT token_sha256 FROM feed_copies WHERE copy_id = ?1 AND status = 'active'").bind(copy).first();
  return row && row.token_sha256 === (await sha256Hex(token)) ? copy : null;
}

// TEST_COPIES_ONLY ("on"; set by scripts/feed/deploy.mjs, never by wrangler.toml): a changed feed runs with it until it is
// checked, so that only the made-up test copies read through it. Any other copy that proved itself gets this one answer,
// its own id and the word, before a row of anything else is read: it is told to wait, not that something is wrong.
export const TEST_COPIES = Object.freeze(["a00", "a99"]);
export const holdFor = (env, copy) => (String(env.TEST_COPIES_ONLY ?? "").trim().toLowerCase() === "on" && !TEST_COPIES.includes(copy) ? { copy, hold: true } : null);

// Runs one call. A failure inside is logged by its kind and leaves as one fixed word, so no SQL, source or other
// copy's name can travel back in an error message.
export async function guarded(name, fn) {
  try {
    return await fn();
  } catch (e) {
    console.error(`feed ${name} failed`, e?.name || "Error");
    throw new Error("feed_error");
  }
}
