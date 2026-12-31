import { TARGETS } from '../core/session';
import { VIRTUAL_DISPLAYS, VIRTUAL_PHONES, VirtualPhone } from '../core/simulator';
import { Chip, Note, SectionTitle } from './common';
import { Icon } from './icons';

export function Displays({ onPickDisplay }: { onPickDisplay: (id: string) => void }) {
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">Hardware</div>
          <h1 className="display">
            Displays & <em>sensors.</em>
          </h1>
        </div>
        <Chip tone="info">Simulated hardware</Chip>
      </div>

      <Note icon="info">
        This preview ships with five virtual displays and two virtual RAW cameras, so every phase of the pipeline can be tested without hardware. In the installed
        Windows app the phone connects over Wi-Fi or a mobile hotspot; hardware colorimeters are not part of this build.
      </Note>

      <SectionTitle title="Virtual displays" hint="Click a display to calibrate it" />
      <section className="grid-2">
        {VIRTUAL_DISPLAYS.map((d) => (
          <div key={d.id} className="card display-card">
            <div className="display-card-head">
              <div>
                <h3>{d.name}</h3>
                <div className="sub">{d.note}</div>
              </div>
              <Chip tone="muted">{d.technology}</Chip>
            </div>
            <div>
              <div className="spec-pair">
                <span className="k">Size and resolution</span>
                <span className="v">{d.size}</span>
              </div>
              <div className="spec-pair">
                <span className="k">Connection</span>
                <span className="v">{d.connection}</span>
              </div>
              <div className="spec-pair">
                <span className="k">Refresh rate</span>
                <span className="v">{d.refreshHz} Hz</span>
              </div>
              <div className="spec-pair">
                <span className="k">Panel bit depth</span>
                <span className="v">
                  {d.bitDepth}-bit · {d.hdr ? 'HDR capable' : 'SDR'}
                </span>
              </div>
              <div className="spec-pair">
                <span className="k">EDID ID</span>
                <span className="v">{d.edid}</span>
              </div>
              <div className="spec-pair">
                <span className="k">Native white point</span>
                <span className="v">
                  x {d.native.white.x.toFixed(4)} · y {d.native.white.y.toFixed(4)}
                </span>
              </div>
            </div>
            <div className="row between">
              <span style={{ fontSize: 12, color: 'var(--text-3)' }}>{TARGETS.filter((t) => !t.hdr).length} SDR targets available</span>
              <button className="btn subtle sm" onClick={() => onPickDisplay(d.id)}>
                Calibrate <Icon name="arrowRight" />
              </button>
            </div>
          </div>
        ))}
      </section>

      <SectionTitle title="Measurement phones" hint="RAW_SENSOR · manual settings locked" />
      <section className="grid-2">
        {VIRTUAL_PHONES.map((p) => {
          const cap = new VirtualPhone(p).capability(VIRTUAL_DISPLAYS[0]);
          return (
            <div key={p.id} className="card display-card">
              <div className="display-card-head">
                <div>
                  <h3>{p.name}</h3>
                  <div className="sub">{p.note}</div>
                </div>
                <Chip tone="gold">RAW only</Chip>
              </div>
              <div>
                <div className="spec-pair">
                  <span className="k">Lens</span>
                  <span className="v">{p.lens}</span>
                </div>
                <div className="spec-pair">
                  <span className="k">Sensor output</span>
                  <span className="v">
                    {cap.rawFormat} · {cap.rawBitDepth}-bit · {cap.cfa}
                  </span>
                </div>
                <div className="spec-pair">
                  <span className="k">Fixed exposure</span>
                  <span className="v">
                    {cap.exposureMs} ms · ISO {cap.iso} · {cap.aperture}
                  </span>
                </div>
                <div className="spec-pair">
                  <span className="k">Optical stabilization / lens shading</span>
                  <span className="v">
                    {cap.ois ? 'on' : 'off'} / {cap.lensShadingApplied ? 'applied to RAW' : 'not applied to RAW'}
                  </span>
                </div>
                <div className="spec-pair">
                  <span className="k">Linearity error</span>
                  <span className="v" style={{ color: cap.linearityErrorPct <= 0.5 ? 'var(--ok)' : 'var(--bad)' }}>
                    {cap.linearityErrorPct.toFixed(2)}% {cap.linearityErrorPct <= 0.5 ? '(within 0.5% limit)' : '(above 0.5% limit)'}
                  </span>
                </div>
                <div className="spec-pair">
                  <span className="k">Flicker analysis</span>
                  <span className="v">
                    {cap.flicker.detected ? `PWM ~${cap.flicker.hz} Hz · ripple ${cap.flicker.ripplePct.toFixed(2)}%` : 'no PWM detected'}
                  </span>
                </div>
                <div className="spec-pair">
                  <span className="k">OS build / camera ID</span>
                  <span className="v">
                    {cap.osBuild} · cam {cap.cameraId}
                  </span>
                </div>
              </div>
              <div className="row wrap" style={{ gap: 8 }}>
                <Chip tone="muted">Auto exposure off</Chip>
                <Chip tone="muted">Auto white balance off</Chip>
                <Chip tone="muted">Autofocus off</Chip>
                <Chip tone="muted">Noise reduction off</Chip>
              </div>
            </div>
          );
        })}
      </section>

      <SectionTitle title="Roadmap" hint="Not in this build" />
      <section className="card pad">
        <div className="kv">
          <div>
            <div className="kv-row">
              <span className="k">Phone RAW capture over Wi-Fi or mobile hotspot</span>
              <span className="v">Available in the Windows app</span>
            </div>
            <div className="kv-row">
              <span className="k">Live phone link with patch IDs and discard on mismatch</span>
              <span className="v">Available in the Windows app</span>
            </div>
            <div className="kv-row">
              <span className="k">Reference anchor import (CSV readings)</span>
              <span className="v">Phase 5 · planned</span>
            </div>
          </div>
          <div>
            <div className="kv-row">
              <span className="k">HDR10 and HLG solve</span>
              <span className="v">Phase 7 · planned</span>
            </div>
            <div className="kv-row">
              <span className="k">Level B spectral modelling</span>
              <span className="v">Phase 8 · simulated here</span>
            </div>
            <div className="kv-row">
              <span className="k">Hardware colorimeter / spectroradiometer support</span>
              <span className="v">Later phase · planned</span>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
