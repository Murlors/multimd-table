import { runtime } from "../internal/backend-workerd.mjs";
export type { WriteCell, WriteRow, WriteSection, WriteCaption, WriteTable } from "../types.js";

export const stringifyTable = runtime.stringifyTable;
