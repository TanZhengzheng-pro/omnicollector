export type NotificationToneKind = "single" | "batch" | "reanalyze";

const getAudioContext = (): AudioContext | null => {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    return AudioCtx ? new AudioCtx() : null;
  } catch {
    return null;
  }
};

const scheduleTone = (
  ctx: AudioContext,
  startAt: number,
  frequency: number,
  duration: number,
  gainValue: number
) => {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(frequency, startAt);
  gain.gain.setValueAtTime(0.0001, startAt);
  gain.gain.exponentialRampToValueAtTime(gainValue, startAt + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, startAt + duration);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(startAt);
  osc.stop(startAt + duration);
};

export const playNotificationTone = (kind: NotificationToneKind) => {
  const ctx = getAudioContext();
  if (!ctx) return;

  const now = ctx.currentTime;

  if (kind === "single") {
    scheduleTone(ctx, now, 784, 0.28, 0.028);
  } else if (kind === "batch") {
    scheduleTone(ctx, now, 659.25, 0.22, 0.026);
    scheduleTone(ctx, now + 0.16, 880, 0.28, 0.03);
    scheduleTone(ctx, now + 0.34, 1046.5, 0.34, 0.032);
  } else {
    scheduleTone(ctx, now, 698.46, 0.2, 0.025);
    scheduleTone(ctx, now + 0.18, 932.33, 0.22, 0.026);
  }

  window.setTimeout(() => {
    void ctx.close().catch(() => undefined);
  }, 1200);
};
