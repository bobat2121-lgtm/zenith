// What a private copy never opens: { hosts: [...], sources: [source keys] }. Both are empty here and on the main Worker.
// Only a private build (scripts/copy/build.mjs, from never_open in copy.json and headline_only in sources.json) writes
// others, in its own output folder.
export const NO_OPEN = { hosts: [], sources: [] };
