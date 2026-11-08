import { HookSet, type SourceHook } from '@leyyo/core';

/**
 * The hook of the graph connections (`docs/hooks.md` of leyyo/common-mono): `opened` when a
 * connection opened, `closed` when it closed. Attached with `graphs.hook(...)`.
 */
export type GraphdbHook = SourceHook;

/** The hooks attached to `graphs`; the base calls them, the pool attaches them. */
export const graphdbHooks: HookSet<GraphdbHook> = new HookSet<GraphdbHook>(
  'graphdb',
  '@leyyo/graphdb',
);
