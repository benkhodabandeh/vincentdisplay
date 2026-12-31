import { useMemo } from 'react';
import {
  CONDITION_INFO,
  cameraFor,
  type ConditionKey,
  type SimConditions,
} from '../core/capture';
import { VIRTUAL_PHONES } from '../core/simulator';
import { Icon } from '../ui/icons';
import { Kv, LensGlyph, Pill } from './ui';

const TRUST = [
  {
    letter: 'A',
    cls: '',
    title: 'Reference-anchored',
    text: 'White point, gamut, luminance and ΔE, relative to a reference measurement.',
  },
  {
    letter: 'B',
    cls: 'b',
    title: 'Spectrally modelled (simulated)',
    text: 'A modelled phone sensitivity and display spectral file build the matrix. Estimated accuracy with a stated uncertainty; never called certified.',
  },
  {
    letter: 'C',
    cls: 'c',
    title: 'Unanchored · Diagnostic',
    text: 'Relative tone and channel balance only. No ΔE, no nits, no gamut, no white point. Can export a profile.',
  },
];

export function DeviceView({
  phoneId,
  conditions,
  onPhone,
  onToggleCondition,
}: {
  phoneId: string;
  conditions: SimConditions;
  onPhone: (id: string) => void;
  onToggleCondition: (key: ConditionKey) => void;
}) {
  const caps = useMemo(() => cameraFor(phoneId, conditions).capabilityReport(), [phoneId, conditions]);
  const rawOk = caps.rawSupported && caps.manualSensor;

  return (
    <div className="m-page m-anim">
      <div className="m-eyebrow">Device</div>
      <h1 className="m-h1">
        The meter, <em>explained.</em>
      </h1>
      <p className="m-lede">One camera measures. The main lens in RAW keeps the sensor linear and every setting fixed.</p>

      <div className="m-sec">
        <h2>Camera</h2>
        <span>Simulated</span>
      </div>
      <div className="m-phones">
        {VIRTUAL_PHONES.map((p) => (
          <button key={p.id} className={`m-phone ${p.id === phoneId ? 'on' : ''}`} onClick={() => onPhone(p.id)} aria-pressed={p.id === phoneId}>
            <LensGlyph />
            <span className="m-phone-text">
              <b>{p.name}</b>
              <small>
                {p.sensor} · {p.aperture}
              </small>
            </span>
            <span className="m-radio">
              <Icon name="check" strokeWidth={2.8} />
            </span>
          </button>
        ))}
      </div>

      <div className="m-sec">
        <h2>Capability report</h2>
        <span>{rawOk ? 'Eligible' : 'Rejected'}</span>
      </div>
      <div className="m-card">
        <div className="m-kv">
          <Kv label="Camera" value={`${caps.cameraId} · ${caps.facing} · main`} />
          <Kv label="Model" value={`${caps.manufacturer} ${caps.model}`} />
          <Kv label="OS build" value={caps.osBuild} />
          <Kv label="RAW capture" value={caps.rawSupported ? `RAW_SENSOR · ${caps.rawBitDepth}-bit · ${caps.cfa}` : 'Not available'} tone={caps.rawSupported ? 'good' : 'bad'} />
          <Kv label="Manual control" value={caps.manualSensor ? 'MANUAL_SENSOR' : 'Missing'} tone={caps.manualSensor ? 'good' : 'bad'} />
          <Kv label="Hardware level" value={caps.hardwareLevel} />
          <Kv label="RAW sizes" value={caps.rawSizes.join(' · ')} />
          <Kv label="ISO range" value={`${caps.isoRange[0]}–${caps.isoRange[1]}`} />
          <Kv label="Exposure range" value={`${caps.exposureRangeMs[0]}–${caps.exposureRangeMs[1]} ms`} />
          <Kv label="Lens" value={caps.lens} />
          <Kv label="Optical stabilisation" value={caps.ois ? 'On' : 'Off · fixed'} />
          <Kv label="Flash" value={caps.flashOff ? 'Off' : 'On'} />
          <Kv label="Lens shading" value={caps.lensShadingApplied ? 'Applied to RAW' : 'Not applied to RAW'} />
        </div>
        {!rawOk && (
          <div className="m-cause">
            <span className="m-k">Cause</span>
            <p>This camera does not offer RAW_SENSOR and MANUAL_SENSOR. A JPEG or YUV reading cannot be calibrated.</p>
          </div>
        )}
        <div className="m-note">
          <Icon name="info" />
          <div>A phone without RAW and manual sensor control is rejected before any reading is taken.</div>
        </div>
      </div>

      <div className="m-sec">
        <h2>Trust levels</h2>
        <span>Set by the PC anchor</span>
      </div>
      <div className="m-card">
        <p className="m-flow-text" style={{ marginTop: 0 }}>
          The phone sends RAW camera signal and patch IDs. The PC sets the trust level from the anchor. The phone never claims colour accuracy.
        </p>
        {TRUST.map((t) => (
          <div key={t.letter} className="m-trust-row">
            <span className={`m-letter ${t.cls}`}>{t.letter}</span>
            <div className="m-trust-text">
              <b>{t.title}</b>
              <span>{t.text}</span>
            </div>
          </div>
        ))}
      </div>

      <div className="m-sec">
        <h2>Simulation</h2>
        <span>Test conditions</span>
      </div>
      <div className="m-card">
        <p className="m-flow-text" style={{ marginTop: 0 }}>
          Turn on a condition, then run preflight again. The app reports the cause and the next action.
        </p>
        {CONDITION_INFO.map((c) => {
          const on = conditions[c.key];
          return (
            <button key={c.key} className="m-switch-row" role="switch" aria-checked={on} onClick={() => onToggleCondition(c.key)}>
              <span className="m-switch-text">
                <b>{c.label}</b>
                <span>{c.hint}</span>
              </span>
              <span className={`m-switch ${on ? 'on' : ''}`} />
            </button>
          );
        })}
        {Object.values(conditions).some(Boolean) && (
          <div className="m-faultline" style={{ marginTop: 12, marginBottom: 0 }}>
            <Pill tone="warn" pulse>
              Test conditions active
            </Pill>
          </div>
        )}
      </div>

      <div className="m-about">
        <b>
          Vincent <em>Display</em>
        </b>
        <p>
          Browser simulator · v{__APP_VERSION__}
          <br />
          Simulated camera. No real sensor is used in this build.
        </p>
        <p>
          Developed by Benyamin Khodabandeh · Greeni™ AI
          <br />
          <a href="https://github.com/benkhodabandeh" target="_blank" rel="noreferrer">
            github.com/benkhodabandeh
          </a>
        </p>
      </div>
    </div>
  );
}
