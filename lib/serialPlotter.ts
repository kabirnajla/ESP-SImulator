import type { SerialLogEntry } from './types';

export interface SerialPlotPoint {
  timeMs: number;
  values: Record<string, number>;
}

/**
 * Parses Arduino Serial Plotter lines such as:
 *   "Temp:27.5, Hum:62.0"
 *   "dist=35 pwm=128"
 *   "12.5, 44.2, 100"
 *   "27.5 62"
 * Ignores pure text banners or TX echo lines (starting with "> ").
 */
export function parseSerialPlotLine(text: string): Record<string, number> | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed.startsWith('>')) return null;

  // 1) Try labeled pairs: "key: value" or "key=value" (supports trailing unit like "27.5C", "62%", "35cm")
  const labeledRegex =
    /([A-Za-z_][A-Za-z0-9_\-]{0,18})\s*[:=]\s*(-?\d+(?:\.\d+)?)(?:°?C|°?F|%|cm|mm|mA|V|ppm|lux|Hz)?/g;
  const labeled: Record<string, number> = {};
  let match: RegExpExecArray | null = null;
  let labeledCount = 0;
  while ((match = labeledRegex.exec(trimmed)) !== null) {
    const num = Number(match[2]);
    if (Number.isFinite(num)) {
      labeled[match[1]] = num;
      labeledCount++;
    }
    if (labeledCount >= 6) break;
  }
  if (labeledCount > 0) return labeled;

  // 2) Try pure numeric CSV / whitespace series: "27.5, 62.0" or "100 200"
  const tokens = trimmed.split(/[\s,;]+/).filter(Boolean);
  if (tokens.length === 0 || tokens.length > 6) return null;
  const parsedNums: number[] = [];
  for (const tok of tokens) {
    if (!/^-?\d+(?:\.\d+)?$/.test(tok)) return null;
    const n = Number(tok);
    if (!Number.isFinite(n)) return null;
    parsedNums.push(n);
  }
  const unlabeled: Record<string, number> = {};
  parsedNums.forEach((n, idx) => {
    unlabeled[`CH${idx + 1}`] = n;
  });
  return unlabeled;
}

export function extractSerialPlotSeries(
  logs: SerialLogEntry[],
  maxPoints = 60,
): {
  channels: string[];
  points: SerialPlotPoint[];
  minVal: number;
  maxVal: number;
} {
  const points: SerialPlotPoint[] = [];
  const channelSet = new Set<string>();

  for (const entry of logs) {
    const parsed = parseSerialPlotLine(entry.text);
    if (!parsed) continue;
    for (const key of Object.keys(parsed)) {
      channelSet.add(key);
    }
    points.push({ timeMs: entry.timeMs, values: parsed });
  }

  const sliced = points.slice(-maxPoints);
  const channels = Array.from(channelSet).slice(0, 6);

  let minVal = Number.POSITIVE_INFINITY;
  let maxVal = Number.NEGATIVE_INFINITY;
  for (const pt of sliced) {
    for (const ch of channels) {
      const v = pt.values[ch];
      if (typeof v === 'number' && Number.isFinite(v)) {
        if (v < minVal) minVal = v;
        if (v > maxVal) maxVal = v;
      }
    }
  }

  if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) {
    minVal = 0;
    maxVal = 100;
  } else if (minVal === maxVal) {
    minVal -= 1;
    maxVal += 1;
  }

  return { channels, points: sliced, minVal, maxVal };
}

/**
 * Calculates equivalent GPIO pin voltage from digital/PWM state (ESP32 3.3V logic).
 */
export function computeGpioPinVoltage(pin: {
  digital: 0 | 1;
  pwmDuty: number;
}): number {
  if (pin.pwmDuty > 0 && pin.pwmDuty < 255) {
    return Number(((pin.pwmDuty / 255) * 3.3).toFixed(2));
  }
  return pin.digital === 1 || pin.pwmDuty >= 255 ? 3.3 : 0;
}
