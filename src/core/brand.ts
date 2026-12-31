/** Shared product identity, credit and trust text for the desktop and Android apps. */
export const BRAND = {
  name: 'Vincent Display',
  creator: 'Benyamin Khodabandeh',
  team: 'Greeni™ AI',
  repo: 'benkhodabandeh/vincentdisplay',
  repoUrl: 'https://github.com/benkhodabandeh/vincentdisplay',
  releasesUrl: 'https://github.com/benkhodabandeh/vincentdisplay/releases',
} as const;

export const CREDIT = `Developed by ${BRAND.creator} under the ${BRAND.team} team`;

export interface TrustLevelInfo {
  letter: 'A' | 'B' | 'C';
  title: string;
  text: string;
}

/** Trust level titles and limits, identical on the PC app and the phone app. */
export function trustLevels(live: boolean): TrustLevelInfo[] {
  return [
    {
      letter: 'A',
      title: 'Reference-anchored',
      text: live
        ? 'Not available in live sessions. It needs a reference instrument to anchor the phone; the simulator can show the workflow.'
        : 'Simulated: a reference measurement anchors the phone, so absolute white point, luminance, gamut and ΔE can be claimed.',
    },
    {
      letter: 'B',
      title: live ? 'Camera + factory-profile estimate' : 'Spectrally modelled (simulated)',
      text: live
        ? 'The calibration fits the phone camera to the display’s factory ICC/EDID anchor and checks held-out patches. Reported as an estimate with uncertainty — never certified.'
        : 'Simulated: the matrix comes from modelled phone sensitivity and a display spectral file, with stated uncertainty.',
    },
    {
      letter: 'C',
      title: 'Unanchored · diagnostic',
      text: 'Diagnostic only. Relative tone curve and, when additivity passes, channel balance. No ΔE, nits, white point or gamut claims.',
    },
  ];
}
