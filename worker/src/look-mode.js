// LOOK (Worker setting): on = the newer look of the portal's pages (portal-look.js). Unset, empty or anything else = off:
// every page byte for byte as before. Spaces and capitals do not matter. Read per request, so it is also the way back.
// Only how a page looks: the items, their order, the counts, the addresses, the forms and what is stored are the same.
export const lookOn = (env) => String(env?.LOOK ?? "").trim().toLowerCase() === "on";
