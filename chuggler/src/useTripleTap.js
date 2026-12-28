import { useRef } from 'react';

const TRIPLE_TAP_MS = 600;

// Returns isTripleTap(key): true on the third tap of the same key within
// TRIPLE_TAP_MS of each other. Counted by hand because mobile browsers don't
// report a running click-count in event.detail for taps.
export function useTripleTap() {
  const state = useRef({});
  return (key) => {
    const now = Date.now();
    const prev = state.current[key];
    const count = prev && now - prev.last <= TRIPLE_TAP_MS ? prev.count + 1 : 1;
    state.current[key] = count >= 3 ? undefined : { count, last: now };
    return count >= 3;
  };
}
