// The ActivityIndex of a store, kept up to date from the store's change log so an update costs only the
// new or changed rows. Shared by the graph and the Inspector.
import { addToIndex, indexActivities, patchIndex, type ActivityIndex } from '../../src/shared/agentGraph';
import type { ActivityStore } from '../render/store';

const cache = new WeakMap<ActivityStore, { v: number; ix: ActivityIndex }>();

export function activityIndex(store: ActivityStore): ActivityIndex {
  const c = cache.get(store);
  if (c && c.v === store.version) return c.ix;
  const changes = c ? store.changesSince(c.v) : null;
  if (!c || !changes || changes.some((x) => x.kind === 'struct')) {
    const ix = indexActivities(store.order);
    cache.set(store, { v: store.version, ix });
    return ix;
  }
  // Only appends and in-place patches: the order array only grew. Append i covers order[from_i, from_i+1).
  const appends = changes.filter((x) => x.kind === 'append');
  for (const ch of changes) {
    if (ch.kind === 'patch') patchIndex(c.ix, ch.rows);
    else if (ch.kind === 'append') {
      const next = appends[appends.indexOf(ch) + 1];
      addToIndex(c.ix, store.order.slice(ch.from, next && next.kind === 'append' ? next.from : store.order.length));
    }
  }
  c.v = store.version;
  return c.ix;
}
