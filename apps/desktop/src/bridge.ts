import type { PlatformBridge } from '@winsight/shared';

declare global {
  interface Window {
    winsight?: PlatformBridge;
  }
}

export function getPlatformBridge(): PlatformBridge {
  if (!window.winsight) {
    throw new Error('WinSight platform bridge is unavailable outside the desktop shell.');
  }
  return window.winsight;
}
