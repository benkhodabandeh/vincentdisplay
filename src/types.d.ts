export {};

/** Vite inlines the preview photo as a data URL so the canvas stays readable in Electron. */
declare module '*.jpg?inline' {
  const src: string;
  export default src;
}

type Unsubscribe = () => void;

declare global {
  /** Injected by Vite from package.json (see vite.config.ts). */
  const __APP_VERSION__: string;

  interface Window {
    vincent?: {
      isDesktop: boolean;
      platform: string;
      /** True when the desktop shell has the live phone link. */
      live?: boolean;
      windowAction: (action: 'minimize' | 'maximize' | 'close') => void;
      linkStatus: () => Promise<import('./core/live').LinkStatus>;
      /** Find a phone on the same Wi-Fi network or phone hotspot and connect. */
      wifiSetup: () => Promise<import('./core/live').WifiSetupResult>;
      /** Connect to a phone address (the address shown in the phone app). */
      linkConnect: (host?: string) => Promise<import('./core/live').LinkConnectResult>;
      linkMeasure: (msg: import('./core/live').LiveMeasureCommand) => Promise<import('./core/live').LiveReply>;
      linkEnd: () => Promise<{ ok: boolean }>;
      linkDisconnect: () => Promise<import('./core/live').LinkStatus | void>;
      getDisplays: () => Promise<import('./core/live').LiveDisplay[]>;
      /** Read-only EDID + factory ICC discovery for the colour anchor. */
      getDisplayAnchor: () => Promise<import('./core/display-anchor').AnchorDiscovery>;
      patchOpen: (displayId: number, opts?: { keepRamp?: boolean }) => Promise<{
        ok: boolean;
        displayId?: number;
        error?: string;
        kept?: boolean;
        ramp?: { saved: boolean; identity: boolean; verified?: boolean; kept?: boolean; error?: string };
      }>;
      patchSet: (color: { r: number; g: number; b: number }) => Promise<{ ok: boolean }>;
      patchClose: () => Promise<{ ok: boolean }>;
      /** Windows Color Management: read the default profile of a display (Electron display id). */
      colorStatus?: (displayId?: string) => Promise<import('./core/profile').ColorProfileResult>;
      /** Windows Color Management: install the ICC, set it as the display default, try to load the tone curve. */
      colorSet?: (req: { displayId?: string; iccBase64: string; profileName: string; rampBase64?: string }) => Promise<import('./core/profile').ColorProfileResult>;
      /** Windows Color Management: make an already installed profile the display default again. */
      colorRestore?: (req: { displayId?: string; targetProfile: string }) => Promise<import('./core/profile').ColorProfileResult>;
      /** Ask GitHub for the latest published release of this repository. */
      checkUpdate: () => Promise<import('./core/update').UpdateInfo>;
      getLogPath: () => Promise<string>;
      showLog: () => Promise<void>;
      openExternal: (url: string) => Promise<void>;
      onPatch: (cb: (color: { r: number; g: number; b: number }) => void) => Unsubscribe;
      patchReady: () => void;
    };
  }
}
