// The Worker's entry point: index.js behind the copy guard (copy-guard.js). Tests import index.js.
import index from "./index.js";
import { guardWorker } from "./copy-guard.js";

export default guardWorker(index);
