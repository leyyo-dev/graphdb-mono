// The literals of the package get their FQNs here (the literal files hold only their
// lists): their texts are under these FQNs, and they are `literal` stereotypes.
import { defineLiteral } from '@leyyo/core';
import { GraphdbConnectionScopeItems } from './graphdb-connection-scope.ts';
import { MemoryDirectionItems } from './testing/memory-direction.ts';
import { FQN } from './leyyo/namespace.ts';

defineLiteral(GraphdbConnectionScopeItems, FQN.of('GraphdbConnectionScope'));
defineLiteral(MemoryDirectionItems, FQN.of('MemoryDirection'));
