/**
 * Типизация нативного API Electron для LineOps Desktop.
 */

export interface DesktopNotificationPayload {
  title: string;
  body: string;
  silent?: boolean;
  urgency?: 'normal' | 'critical' | 'low';
}

export interface DesktopLineProxyStatus {
  running: boolean;
  port: number;
  host: string;
  link: string | null;
  upstreams?: string[];
  error?: string | null;
}

export interface LineOpsDesktopApi {
  isDesktop: boolean;
  isAppImage?: boolean;
  platform: string;
  version: string;
  onProtocolLink: (callback: (link: string) => void) => () => void;
  sendNotification: (opts: DesktopNotificationPayload) => void;
  getLineProxyStatus: () => Promise<DesktopLineProxyStatus>;
  startLineProxy: (opts?: { port?: number; host?: string; upstream?: string; upstreams?: string[] }) => Promise<{ ok: boolean; status: DesktopLineProxyStatus; error?: string }>;
  stopLineProxy: () => Promise<{ ok: boolean; status: DesktopLineProxyStatus }>;
  setActiveLineProxyLink: (link: string) => void;
  copyToClipboard: (text: string) => void;
  openExternal: (url: string) => void;
  minimize: () => void;
  maximize: () => void;
  close: () => void;
  isMaximized: () => Promise<boolean>;
  reload?: (ignoreCache?: boolean) => void;
  toggleFullscreen?: () => void;
  switchUrl?: (target: 'remote' | 'local') => void;
  isStandMode?: () => Promise<boolean>;
  resetStand?: () => Promise<{ ok: boolean; error?: string }>;
}

declare global {
  interface Window {
    lineopsDesktop?: LineOpsDesktopApi;
  }
}
