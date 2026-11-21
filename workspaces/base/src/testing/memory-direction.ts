// leyyo-define:literal
const ITEMS = ['out', 'in', 'both'] as const;
/** Which edges of a node a traversal of the memory graph follows: outgoing, incoming or both. */
export type MemoryDirection = (typeof ITEMS)[number];
/** The directions of a traversal of the memory graph. */
export const MemoryDirectionItems: readonly [MemoryDirection, ...MemoryDirection[]] = ITEMS;
