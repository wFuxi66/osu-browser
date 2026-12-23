import type { LaneGame } from './laneGame';
import type { StdGame } from './stdGame';

const KEPT = ['scoreV1', 'combo', 'maxCombo', 'comboChangedAt', 'counts', 'health', 'errors', 'hpLog', 'keyCounts', 'cursor', 'firstTime'];

/** Test mode: a mod changed while playing makes a new game, which takes over the play so far. */
export function carryPlay(from: StdGame | LaneGame, to: StdGame | LaneGame) {
  for (const k of KEPT) if (k in from) Reflect.set(to, k, Reflect.get(from, k));
}
