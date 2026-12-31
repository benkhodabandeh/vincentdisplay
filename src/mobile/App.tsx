import { isNative } from './native';
import { LiveApp } from './LiveApp';
import { SimApp } from './SimApp';

/**
 * Android app root.
 * On a phone (native bridge present) the app is live: real RAW camera, real
 * Wi-Fi / hotspot link to the PC. In a plain browser preview it falls back to
 * the clearly-labelled simulator, so the UI can be looked at without hardware.
 */
export function MobileApp() {
  return isNative() ? <LiveApp /> : <SimApp />;
}
