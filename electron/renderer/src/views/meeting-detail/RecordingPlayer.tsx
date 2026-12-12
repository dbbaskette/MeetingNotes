import { useEffect, useMemo, useState } from 'react';
import type { Bookmark } from '../../../../shared/journal';
import { stamp } from '../../../../shared/meeting-insights';
import { Icon } from '../../components/icons';
import { api } from '../../ipc/client';
import { fmtPlaybackRate, SKIP_SECONDS } from '../../lib/audio-controls';
import { toFileUrl } from '../../lib/file-url';
import { usePlaybackTime } from '../../lib/playback-clock';
import type { usePlayback } from './hooks/usePlayback';
import type { MeetingDetail } from './types';

// Only this transport subscribes to the clock. A waveform is optional, and
// rapid keyboard navigation through the library should never launch decoders.
export function RecordingPlayer({
  meeting,
  marks,
  playback,
}: {
  meeting: MeetingDetail;
  marks: Bookmark[];
  playback: ReturnType<typeof usePlayback>;
}) {
  const { audioRef, playbackClock, onTimeUpdate, rate, cycleRate, applyRate, skipBy } = playback;
  const now = usePlaybackTime(playbackClock);
  const [duration, setDuration] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [failed, setFailed] = useState(false);
  const [peaks, setPeaks] = useState<number[]>([]);
  const span = duration || meeting.durationS || 0;
  useEffect(() => {
    if (!(duration || meeting.durationS) || failed || !api.journal?.wave) return;
    let current = true;
    const timer = setTimeout(() => {
      void api.journal
        .wave(meeting.id)
        .then((data) => {
          if (current) setPeaks(data);
        })
        .catch(() => {
          /* plain scrubber */
        });
    }, 500);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [meeting.id, meeting.durationS, duration, failed]);
  const bars = useMemo(
    () =>
      Array.from({ length: 128 }, (_, i) => {
        const height = Math.max(2, ...peaks.slice(i * 4, i * 4 + 4).map((p) => p * 0.32));
        return 'M' + (i * 3 + 1) + ' ' + (17 - height / 2) + 'v' + height;
      }).join(' '),
    [peaks],
  );
  const progress = span ? Math.min(1, now / span) : 0;
  return (
    <>
      <audio
        ref={audioRef}
        preload="metadata"
        src={toFileUrl(meeting.audioPath)}
        onTimeUpdate={onTimeUpdate}
        onVolumeChange={(e) => setMuted(e.currentTarget.muted)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onError={() => {
          setPlaying(false);
          setFailed(true);
        }}
        onLoadedMetadata={(e) => {
          applyRate();
          setFailed(false);
          const value = e.currentTarget.duration;
          if (Number.isFinite(value)) setDuration(value);
        }}
      />
      <button
        className="jump"
        disabled={failed}
        onClick={() => skipBy(-SKIP_SECONDS)}
        title="Back 15 seconds (←)"
        aria-label="Back 15 seconds"
      >
        <Icon name="rotate-ccw" />
        15
      </button>
      <button
        className="play-toggle"
        disabled={failed}
        aria-label={playing ? 'Pause' : 'Play'}
        title={playing ? 'Pause (Space)' : 'Play (Space)'}
        onClick={() => {
          const el = audioRef.current;
          if (el?.paused)
            void el.play().catch((e: Error) => {
              if (e.name !== 'AbortError') setFailed(true);
            });
          else el?.pause();
        }}
      >
        <svg aria-hidden="true" width="16" height="16" fill="currentColor" viewBox="0 0 20 20">
          <path d={playing ? 'M4 3h4v14H4zM12 3h4v14h-4z' : 'M5 2v16l13-8z'} />
        </svg>
      </button>
      <button
        className="jump"
        disabled={failed}
        onClick={() => skipBy(SKIP_SECONDS)}
        title="Forward 15 seconds (→)"
        aria-label="Forward 15 seconds"
      >
        15
        <Icon name="rotate-cw" />
      </button>
      {failed ? (
        <span className="player-unavailable" role="status">
          Audio unavailable
        </span>
      ) : (
        <>
          <time>{stamp(now)}</time>
          <div className="player-track">
            <svg viewBox="0 0 384 34" preserveAspectRatio="none" aria-hidden="true">
              <path d={bars} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" opacity=".42" />
              <svg width={progress * 384} height="34" overflow="hidden">
                <path d={bars} stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              </svg>
              {span > 0 &&
                marks.map((b) => (
                  <path
                    key={b.id}
                    d={'M' + (384 * b.seconds) / span + ' 1v32'}
                    strokeWidth="2"
                    className="player-mark"
                  />
                ))}
              <path d={'M' + 384 * progress + ' 1v32'} stroke="currentColor" strokeWidth="2" />
            </svg>
            <input
              type="range"
              min={0}
              max={span || 1}
              disabled={!duration}
              value={Math.min(now, span)}
              aria-label="Recording position"
              aria-valuetext={stamp(now) + ' of ' + stamp(span)}
              onChange={(e) => {
                const seconds = +e.target.value;
                if (audioRef.current) audioRef.current.currentTime = seconds;
                playbackClock.set(seconds);
              }}
            />
          </div>
          <time>{stamp(span)}</time>
          <button
            className="speed"
            onClick={cycleRate}
            title="Playback speed"
            aria-label={'Playback speed ' + fmtPlaybackRate(rate)}
          >
            {fmtPlaybackRate(rate)}
          </button>
        </>
      )}
      <button
        className="sound"
        disabled={failed}
        aria-label="Mute recording"
        aria-pressed={muted}
        title="Mute or unmute"
        onClick={() => {
          if (audioRef.current) audioRef.current.muted = !audioRef.current.muted;
        }}
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 20 20"
          stroke="currentColor"
          fill="none"
          strokeWidth="1.6"
          aria-hidden="true"
        >
          <path d="M2 7h4l5-4v14l-5-4H2z" />
          <path d="M14 6q4 4 0 8" />
        </svg>
      </button>
    </>
  );
}
