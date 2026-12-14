'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';

/** A set of selected ids that forgets the ids that are no longer on screen (after a filter, a refresh or a bulk edit). */
export function useSelection(visibleIds: readonly string[]) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const key = visibleIds.join('|');

  useEffect(() => {
    setSelected((prev) => {
      const visible = new Set(visibleIds);
      const next = new Set([...prev].filter((id) => visible.has(id)));
      return next.size === prev.size ? prev : next;
    });
    // `key` stands for the contents of `visibleIds`
  }, [key]);

  const toggle = useCallback((id: string, on?: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      const add = on ?? !next.has(id);
      if (add) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  const toggleMany = useCallback((ids: readonly string[], on: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }, []);
  const clear = useCallback(() => setSelected(new Set()), []);
  return useMemo(
    () => ({ selected, toggle, toggleMany, clear, count: selected.size }),
    [selected, toggle, toggleMany, clear],
  );
}
