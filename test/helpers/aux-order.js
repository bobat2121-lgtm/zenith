// The aux feed once ordered by nm_rowid alone; it now orders by auxOrderSql (dup-fold.js), the same order while no
// article was added by hand. Tests that pin the feed's SQL text by a recorded digest put the old order term back first,
// so the digest still proves that nothing else in the statement moved.
import { auxOrderSql } from "../../worker/src/dup-fold.js";

export const withOldAuxOrder = (sql) => sql.replaceAll(auxOrderSql("i"), "i.nm_rowid DESC");
