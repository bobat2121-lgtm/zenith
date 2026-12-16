// The one ticker pattern: upper-case letters, digits and dots, 1 to 10 characters, starting with a
// letter or a digit. A "/" or "-" in an exchange's own form is written as "." (TS.B). No imports, so
// the build scripts, the grader CLI's rubric loader and the Worker read the same rule.
export const TICKER_RE = /^[A-Z0-9][A-Z0-9.]{0,9}$/;
