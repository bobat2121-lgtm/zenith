// A stand-in for scripts/rubric-template.mjs, used by the copy tests only while the repo has none: the same two
// functions over a made-up rulebook that holds just the tables the Worker reads.
const BANDS = `## 2. Score scale and bands

| Score | Band | Meaning | Feed |
|---|---|---|---|
| 90-100 | **Lead** | Act today | Top |
| 70-89 | **Digest** | Next note | Main feed |
| 40-69 | **Borderline** | Context | Collapsed |
| 0-39 | **Reject** | No action | Hidden |
`;
const TEXT = {
  "core.md": `# Core rubric

## 1. Scope

{{COVERED_LIST}}

{{ANALYST_RULES}}

${BANDS}
## 6. Always surface: hard floors

| id | When | Floor |
|---|---|---|
| \`results\` | Results of a covered company | 80 |
`,
  "auxiliary.md": `# Auxiliary rubric

The covered universe (core.md section 1): {{COVERED_LIST}}

{{ANALYST_RULES}}

${BANDS}`,
};

export function renderTemplate(name, values) {
  return TEXT[name].replace(/\{\{([A-Z_]+)\}\}/g, (m, k) => {
    if (typeof values[k] !== "string") throw new Error(`${name}: {{${k}}} is not filled`);
    return values[k].trim();
  });
}
export const coveredList = (companies, tickers) => tickers.map((t) => `${t} ${/^name: "([^"]+)"$/m.exec(companies[t])[1]}`).join(" · ");
