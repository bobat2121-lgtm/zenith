// The forms of a page's address: the one form its copies share (canonUrl; cleanUrl for an address a person sends) and those the
// news rows may hold it under (formsOf). Pure.
export const NEWS_FORM_ROWS = 50; // rows read per form of an address

// https, no leading www., no utm_*/fbclid/gclid/mc_* parameters, no trailing
// slash; the fragment is kept (Legistar #vote- and FPDS fragments are records
// of their own). A URL that does not parse is returned as given.
export function canonUrl(u) {
  try {
    const x = new URL(u);
    x.protocol = "https:";
    x.hostname = x.hostname.replace(/^www\./, "");
    for (const k of [...x.searchParams.keys()]) if (/^(utm_|fbclid|gclid|mc_)/i.test(k)) x.searchParams.delete(k);
    return `${x.hostname}${x.pathname.replace(/\/+$/, "")}${x.search}${x.hash}`;
  } catch {
    return String(u ?? "");
  }
}

// Share and campaign codes canonUrl (utm_*, fbclid, gclid, mc_*) does not drop. Only names that never pick an article.
const TRACKING = new Set(["igshid", "msclkid", "dclid", "yclid", "twclid", "ttclid", "gbraid", "wbraid", "srsltid", "gad_source", "li_fat_id",
  "cmpid", "ncid", "icid", "smid", "s_cid", "sr_share", "xtor", "wt_mc", "mkt_tok", "_hsenc", "_hsmi", "hsctatracking", "vero_id", "oly_enc_id",
  "oly_anon_id", "guccounter", "guce_referrer", "guce_referrer_sig", "ref_src", "ref_url", "trk", "trkinfo", "fb_action_ids", "fb_action_types"]);

// An address in the form two copies of one article share: canonUrl, less the codes above and a text-highlight fragment.
export function cleanUrl(u) {
  try {
    const x = new URL(u);
    for (const k of [...x.searchParams.keys()]) if (TRACKING.has(k.toLowerCase())) x.searchParams.delete(k);
    x.hash = x.hash.replace(/:~:.*$/, "").replace(/^#$/, "");
    return canonUrl(x.href);
  } catch {
    return canonUrl(u);
  }
}
// The cleaned address without its fragment (a place on the page). One that starts with / or ! picks the page, so it stays.
export const noFragment = (clean) => (/^[^#]*#[/!]/.test(clean) ? clean : clean.split("#")[0]);

export const FORMS = ["https://", "https://www.", "http://", "http://www."];
export const urlOf = (clean) => { try { return new URL(`https://${clean}`); } catch { return null; } };
// What the stored forms of a cleaned address start with.
export function formsOf(clean) {
  const u = urlOf(clean), path = `${u.hostname}${u.pathname.replace(/\/+$/, "")}`;
  return FORMS.flatMap((f) => [...new Set([`${path}${u.search}`, path])].map((s) => f + s));
}
