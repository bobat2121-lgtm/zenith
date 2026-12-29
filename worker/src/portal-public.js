// PORTAL_PUBLIC as its one word: "redirect", "off", or "on" for anything else (portal-gate.js says what each does). On its own,
// without an import, because the posts to Discord read it too (brief.js linkBase).
export function publicPortalSwitch(env) {
  const v = typeof env?.PORTAL_PUBLIC === "string" ? env.PORTAL_PUBLIC.trim() : "";
  return v === "redirect" || v === "off" ? v : "on";
}
