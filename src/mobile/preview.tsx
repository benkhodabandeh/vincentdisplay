import { useCallback, useEffect, useRef, useState } from 'react';
import { isNative, native, subscribeNative } from './native';
import { Icon } from '../ui/icons';
import { Note, Spinner } from './ui';

const START_TIMEOUT_MS = 9000;

/**
 * Camera preview box for the phone app: a small live view of the back camera
 * so the user can aim it at the centre of the display. The preview uses the
 * normal camera mode; meter readings always use RAW with locked settings.
 */
export function CameraPreview({ perm, onNeedPermission, paused, pausedText }: { perm: boolean; onNeedPermission: () => void; paused: boolean; pausedText?: string }) {
  const [on, setOn] = useState(false);
  const [starting, setStarting] = useState(false);
  const [image, setImage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [frames, setFrames] = useState(0);
  const timerRef = useRef<number | null>(null);
  const onRef = useRef(false);

  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  useEffect(() => {
    if (!isNative()) return;
    const off = subscribeNative((e) => {
      if (e.type === 'preview') {
        clearTimer();
        setImage(e.image);
        setStarting(false);
        setOn(true);
        onRef.current = true;
        setError(null);
        setFrames((n) => n + 1);
      } else if (e.type === 'preview-state') {
        onRef.current = e.on;
        setOn(e.on);
        setStarting(false);
        if (!e.on) setImage(null);
      } else if (e.type === 'preview-error') {
        onRef.current = false;
        setOn(false);
        setStarting(false);
        setImage(null);
        setError(`${e.message} (${e.code})`);
      }
    });
    return () => {
      off();
      clearTimer();
      if (isNative()) native.previewStop();
    };
  }, []);

  const stop = useCallback(() => {
    clearTimer();
    onRef.current = false;
    setOn(false);
    setStarting(false);
    setImage(null);
    native.previewStop();
  }, []);

  // The PC session uses the camera in RAW mode; stop the preview while it runs.
  useEffect(() => {
    if (paused && (onRef.current || starting)) stop();
  }, [paused, starting, stop]);

  const start = () => {
    if (!perm) {
      onNeedPermission();
      return;
    }
    if (paused) return;
    setError(null);
    setStarting(true);
    onRef.current = true;
    native.previewStart();
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      if (onRef.current && !image) {
        setStarting(false);
        setError('No preview frame came within 9 seconds. Close other camera apps and try again.');
        native.previewStop();
        onRef.current = false;
        setOn(false);
      }
    }, START_TIMEOUT_MS);
  };

  const active = on || starting;

  return (
    <div className="m-prev-wrap">
      <div className="m-prev-box" data-state={image ? 'live' : active ? 'wait' : 'off'}>
        {image ? (
          <img src={image} alt="Back camera preview" />
        ) : (
          <div className="m-prev-empty">
            {starting ? (
              <>
                <Spinner size={16} /> Starting the camera preview…
              </>
            ) : (
              <>
                <Icon name="eye" />
                <span>Preview is off</span>
              </>
            )}
          </div>
        )}
        {image && (
          <>
            <span className="m-prev-reticle" aria-hidden="true" />
            <span className="m-prev-live">
              <i /> {paused ? 'Paused' : 'Preview'}
              {frames > 0 ? ` · ${frames} frames` : ''}
            </span>
          </>
        )}
      </div>
      {error && (
        <div className="m-note bad" style={{ marginTop: 10 }}>
          <Icon name="alert" />
          <div>
            <b>The camera preview is not available.</b>
            <br />
            Cause: {error}
            <br />
            Next action: the meter still works without the preview. If the preview is needed to aim the phone, close other camera apps and try again.
          </div>
        </div>
      )}
      <div className="m-cap-actions">
        {active ? (
          <button className="m-btn subtle small" onClick={stop}>
            <Icon name="x" /> Hide camera preview
          </button>
        ) : (
          <button className="m-btn subtle small" onClick={start} disabled={paused}>
            <Icon name="eye" /> Show camera preview
          </button>
        )}
        <span className="m-prev-hint">{paused ? (pausedText ?? 'Preview is paused while the PC measures patches.') : 'Aim the back camera at the centre of the display.'}</span>
      </div>
      <Note icon="info">
        <b>Framing aid only.</b> The preview uses the normal camera mode (auto exposure and colour). Meter readings always use the RAW camera with locked settings.
      </Note>
    </div>
  );
}
