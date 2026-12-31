/**
 * Combined calibration record helpers: one measurement of tone and colour,
 * exported to any SDR output format.
 */
import type { ColourReport } from './camera-colour';
import type { SessionResult } from './session';
import type { CalibrationRecord } from './profile';

export {
  buildCalibratedProfile,
  buildVerificationReport,
  calibratedBaseName,
  calibratedDescription,
  calibrationTargetChoices,
  targetCurveLabel,
  VERIFY_LIMITS,
  whiteBalanceGains,
  xyText,
  type CalibratedProfile,
  type CalibrationRecord,
  type CalibrationTargetChoice,
  type VerificationReport,
  type VerifyCheck,
} from './profile';

/** Build the storable calibration record from a finished combined session. */
export function buildCalibrationRecord(input: {
  displayId: string | null;
  displayName: string;
  targetId: string;
  anchorLabel: string;
  tone: SessionResult;
  colour: ColourReport | null;
}): CalibrationRecord {
  // The live proof (patch readings and log) is not needed for a profile and
  // would fill localStorage; keep the diagnostic result only.
  const { live: _live, ...tone } = input.tone;
  return {
    schema: 'vincent.calibration/1',
    id: `cal-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    createdAt: new Date().toISOString(),
    displayId: input.displayId,
    displayName: input.displayName,
    targetId: input.targetId,
    anchorLabel: input.anchorLabel,
    tone,
    colour: input.colour,
  };
}
