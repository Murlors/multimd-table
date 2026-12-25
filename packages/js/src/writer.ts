import { runtime } from "./internal/backend.js";
export type { WriteCell, WriteRow, WriteSection, WriteCaption, WriteTable } from "./types.js";

/** Serialize a canonical MultiMarkdown table without a trailing newline; throws RangeError if the grid is invalid or cannot be represented losslessly. */
export const stringifyTable = runtime.stringifyTable;
