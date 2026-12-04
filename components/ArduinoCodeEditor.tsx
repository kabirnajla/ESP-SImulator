'use client';

import React, { useEffect, useMemo, useRef } from 'react';

type HighlightKind =
  | 'plain'
  | 'comment'
  | 'preproc'
  | 'string'
  | 'number'
  | 'type'
  | 'control'
  | 'api'
  | 'const';

interface HighlightSegment {
  text: string;
  kind: HighlightKind;
}

const TYPE_WORDS = new Set([
  'void', 'int', 'long', 'short', 'byte', 'float', 'double', 'bool', 'boolean',
  'char', 'String', 'unsigned', 'signed', 'const', 'static', 'struct', 'typedef',
  'uint8_t', 'int8_t', 'uint16_t', 'int16_t', 'uint32_t', 'int32_t', 'size_t',
  'Servo', 'DHT', 'IPAddress', 'LiquidCrystal_I2C', 'Adafruit_SSD1306',
  'Adafruit_NeoPixel', 'Adafruit_INA219', 'File', 'esp_now_peer_info_t',
  'esp_now_send_status_t', 'esp_err_t',
]);

const CONTROL_WORDS = new Set([
  'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'default',
  'break', 'continue', 'return', 'true', 'false', 'NULL', 'nullptr',
]);

const API_WORDS = new Set([
  'setup', 'loop', 'Serial', 'WiFi', 'Wire', 'SD', 'pinMode', 'digitalWrite',
  'digitalRead', 'analogRead', 'analogWrite', 'ledcSetup', 'ledcAttachPin',
  'ledcWrite', 'ledcWriteTone', 'tone', 'noTone', 'pulseIn', 'delay',
  'delayMicroseconds', 'millis', 'micros', 'map', 'constrain', 'min', 'max',
  'abs', 'isnan', 'isfinite', 'sin', 'cos', 'sqrt', 'pow', 'random', 'sizeof',
  'strlen', 'memcpy', 'strcpy', 'strncpy', 'memset',
  'esp_now_init', 'esp_now_deinit', 'esp_now_add_peer', 'esp_now_send',
  'esp_now_register_recv_cb', 'esp_now_register_send_cb', 'esp_wifi_set_channel',
  'begin', 'println', 'print', 'status', 'localIP', 'softAP', 'softAPIP',
  'macAddress', 'config', 'disconnect', 'reconnect', 'scanNetworks', 'SSID',
  'RSSI', 'mode', 'channel', 'beginTransmission', 'endTransmission',
  'requestFrom', 'available', 'read', 'readString', 'readStringUntil', 'open',
  'exists', 'remove', 'rename', 'close', 'seek', 'position', 'size', 'peek',
  'attach', 'detach', 'attached', 'write', 'writeMicroseconds', 'readMicroseconds',
  'init', 'backlight', 'clear', 'setCursor', 'noDisplay', 'display',
  'clearDisplay', 'setTextSize', 'setTextColor', 'drawRect', 'fillRect',
  'drawCircle', 'fillCircle', 'drawLine', 'Color', 'setPixelColor', 'show',
  'setBrightness', 'numPixels', 'readTemperature', 'readHumidity',
  'getBusVoltage_V', 'getCurrent_mA', 'getPower_mW',
]);

const CONST_WORDS = new Set([
  'HIGH', 'LOW', 'INPUT', 'OUTPUT', 'INPUT_PULLUP', 'LED_BUILTIN',
  'WL_IDLE_STATUS', 'WL_NO_SSID_AVAIL', 'WL_CONNECTED', 'WL_CONNECT_FAILED',
  'WL_DISCONNECTED', 'WIFI_OFF', 'WIFI_STA', 'WIFI_AP', 'WIFI_AP_STA',
  'ESP_OK', 'ESP_FAIL', 'ESP_NOW_SEND_SUCCESS', 'ESP_NOW_SEND_FAIL',
  'FILE_READ', 'FILE_WRITE', 'FILE_APPEND', 'DHT11', 'DHT22',
  'HEX', 'BIN', 'OCT', 'DEC', 'SSD1306_SWITCHCAPVCC', 'WHITE', 'BLACK',
  'NEO_GRB', 'NEO_KHZ800', 'PI',
]);

const TOKEN_CLASSES: Record<HighlightKind, string> = {
  plain: 'text-[#E2E8F0]',
  comment: 'text-[#6A9955] italic',
  preproc: 'text-[#C586C0]',
  string: 'text-[#CE9178]',
  number: 'text-[#B5CEA8]',
  type: 'text-[#4EC9B0]',
  control: 'text-[#C586C0]',
  api: 'text-[#DCDCAA]',
  const: 'text-[#4FC1FF]',
};

function tokenizeLines(code: string): HighlightSegment[][] {
  const lines = code.split('\n');
  const result: HighlightSegment[][] = [];
  let inBlockComment = false;

  for (const line of lines) {
    const segs: HighlightSegment[] = [];
    const pushSeg = (kind: HighlightKind, text: string) => {
      if (!text) return;
      const last = segs[segs.length - 1];
      if (last && last.kind === kind) {
        last.text += text;
      } else {
        segs.push({ kind, text });
      }
    };

    let i = 0;
    const len = line.length;

    while (i < len) {
      if (inBlockComment) {
        const endIdx = line.indexOf('*/', i);
        if (endIdx === -1) {
          pushSeg('comment', line.slice(i));
          i = len;
        } else {
          pushSeg('comment', line.slice(i, endIdx + 2));
          i = endIdx + 2;
          inBlockComment = false;
        }
        continue;
      }

      const ch = line[i];

      // Preprocessor line (#include / #define / ...)
      if (ch === '#' && line.slice(0, i).trim() === '') {
        let j = i + 1;
        while (j < len && /[A-Za-z0-9_]/.test(line[j])) j++;
        pushSeg('preproc', line.slice(i, j));
        i = j;
        if (line.slice(0, j).trim() === '#include') {
          const rest = line.slice(i);
          const angleMatch = rest.match(/^(\s*)(<[^>]+>)/);
          if (angleMatch) {
            pushSeg('plain', angleMatch[1]);
            pushSeg('string', angleMatch[2]);
            i += angleMatch[0].length;
          }
        }
        continue;
      }

      // Line comment
      if (ch === '/' && line[i + 1] === '/') {
        pushSeg('comment', line.slice(i));
        break;
      }

      // Block comment start
      if (ch === '/' && line[i + 1] === '*') {
        const endIdx = line.indexOf('*/', i + 2);
        if (endIdx === -1) {
          pushSeg('comment', line.slice(i));
          inBlockComment = true;
          break;
        }
        pushSeg('comment', line.slice(i, endIdx + 2));
        i = endIdx + 2;
        continue;
      }

      // String / char literal
      if (ch === '"' || ch === "'") {
        let j = i + 1;
        while (j < len) {
          if (line[j] === '\\' && j + 1 < len) {
            j += 2;
          } else if (line[j] === ch) {
            j++;
            break;
          } else {
            j++;
          }
        }
        pushSeg('string', line.slice(i, j));
        i = j;
        continue;
      }

      // Number / hex literal
      if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(line[i + 1] ?? ''))) {
        let j = i;
        if (ch === '0' && (line[i + 1] === 'x' || line[i + 1] === 'X')) {
          j += 2;
          while (j < len && /[0-9a-fA-F]/.test(line[j])) j++;
        } else {
          while (j < len && /[0-9.]/.test(line[j])) j++;
          if (j < len && /[fFlLuU]/.test(line[j])) j++;
        }
        pushSeg('number', line.slice(i, j));
        i = j;
        continue;
      }

      // Identifier
      if (/[A-Za-z_]/.test(ch)) {
        let j = i + 1;
        while (j < len && /[A-Za-z0-9_]/.test(line[j])) j++;
        const word = line.slice(i, j);
        let kind: HighlightKind = 'plain';
        if (TYPE_WORDS.has(word)) kind = 'type';
        else if (CONTROL_WORDS.has(word)) kind = 'control';
        else if (CONST_WORDS.has(word)) kind = 'const';
        else if (API_WORDS.has(word)) kind = 'api';
        pushSeg(kind, word);
        i = j;
        continue;
      }

      pushSeg('plain', ch);
      i++;
    }

    result.push(segs);
  }

  return result;
}

interface ArduinoCodeEditorProps {
  value: string;
  onChange: (next: string) => void;
  activeLine: number | null;
  isRunning: boolean;
  textareaRef?: React.RefObject<HTMLTextAreaElement | null>;
  onCursorSync?: () => void;
}

const LINE_HEIGHT_PX = 19.2;

export default function ArduinoCodeEditor({
  value,
  onChange,
  activeLine,
  isRunning,
  textareaRef: externalRef,
  onCursorSync,
}: ArduinoCodeEditorProps) {
  const internalTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);
  const preRef = useRef<HTMLPreElement | null>(null);

  const assignTextareaRef = (el: HTMLTextAreaElement | null) => {
    internalTextareaRef.current = el;
    if (externalRef) {
      externalRef.current = el;
    }
  };

  const tokenizedLines = useMemo(() => tokenizeLines(value), [value]);
  const lineCount = Math.max(1, tokenizedLines.length);
  const effectiveActiveLine =
    isRunning && activeLine !== null && activeLine >= 1 && activeLine <= lineCount
      ? activeLine
      : null;

  const handleScroll = () => {
    const ta = internalTextareaRef.current;
    if (!ta) return;
    if (gutterRef.current) gutterRef.current.scrollTop = ta.scrollTop;
    if (preRef.current) {
      preRef.current.scrollTop = ta.scrollTop;
      preRef.current.scrollLeft = ta.scrollLeft;
    }
  };

  // Gently keep executing line visible while watching simulation run (never steal focus while typing)
  useEffect(() => {
    const ta = internalTextareaRef.current;
    if (!ta || effectiveActiveLine === null) return;
    if (typeof document !== 'undefined' && document.activeElement === ta) return;
    const targetTop = (effectiveActiveLine - 1) * LINE_HEIGHT_PX + 12;
    const targetBottom = targetTop + LINE_HEIGHT_PX;
    if (targetTop < ta.scrollTop + 12) {
      ta.scrollTop = Math.max(0, targetTop - LINE_HEIGHT_PX * 2);
      handleScroll();
    } else if (targetBottom > ta.scrollTop + ta.clientHeight - 12) {
      ta.scrollTop = Math.max(0, targetBottom - ta.clientHeight + LINE_HEIGHT_PX * 2);
      handleScroll();
    }
  }, [effectiveActiveLine]);

  return (
    <div
      data-testid="arduino-code-editor"
      data-active-line={effectiveActiveLine ?? ''}
      className="relative flex flex-1 min-h-0 overflow-hidden bg-[#1E1E1E]"
    >
      {/* Synced Line Gutter */}
      <div
        ref={gutterRef}
        aria-hidden="true"
        className="w-11 py-3 bg-[#1A1A1A] border-r border-[#2D2D2D] text-right font-mono text-[12px] leading-[19.2px] text-stone-500 select-none overflow-hidden shrink-0 tabular-nums"
      >
        {Array.from({ length: lineCount }, (_, idx) => {
          const lineNum = idx + 1;
          const isCurrent = effectiveActiveLine === lineNum;
          return (
            <div
              key={lineNum}
              data-active-line={isCurrent ? lineNum : undefined}
              className={`h-[19.2px] pr-2 flex items-center justify-end gap-1 ${
                isCurrent
                  ? 'bg-[#EA580C]/45 text-amber-100 font-bold shadow-[inset_-2px_0_0_#EA580C]'
                  : ''
              }`}
            >
              {isCurrent && (
                <span className="inline-block w-1.5 h-1.5 rounded-full bg-[#FB923C]" />
              )}
              <span>{lineNum}</span>
            </div>
          );
        })}
      </div>

      {/* Layered Syntax Highlighted Underlay + Aligned Transparent Textarea */}
      <div className="relative flex-1 min-w-0 min-h-0 overflow-hidden">
        <pre
          ref={preRef}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 m-0 py-3 px-3 font-mono text-[12px] leading-[19.2px] tabular-nums whitespace-pre overflow-hidden select-none"
        >
          {tokenizedLines.map((segs, idx) => {
            const lineNum = idx + 1;
            const isCurrent = effectiveActiveLine === lineNum;
            return (
              <div
                key={lineNum}
                className={`h-[19.2px] min-w-full ${
                  isCurrent
                    ? 'bg-[#EA580C]/20 shadow-[inset_2px_0_0_#EA580C]'
                    : ''
                }`}
              >
                {segs.length === 0 ? (
                  ' '
                ) : (
                  segs.map((seg, sIdx) => (
                    <span
                      key={sIdx}
                      data-token-kind={seg.kind}
                      className={TOKEN_CLASSES[seg.kind]}
                    >
                      {seg.text}
                    </span>
                  ))
                )}
              </div>
            );
          })}
        </pre>

        <textarea
          ref={assignTextareaRef}
          aria-label="ESP32 Arduino C++ Code Editor"
          value={value}
          onChange={(e) => {
            onChange(e.target.value);
            onCursorSync?.();
          }}
          onSelect={onCursorSync}
          onKeyUp={onCursorSync}
          onClick={onCursorSync}
          onScroll={handleScroll}
          spellCheck={false}
          wrap="off"
          className="relative z-10 w-full h-full py-3 px-3 m-0 bg-transparent text-transparent caret-[#F8FAFC] selection:bg-sky-500/35 selection:text-transparent font-mono text-[12px] leading-[19.2px] tabular-nums whitespace-pre resize-none focus:outline-none overflow-auto"
        />
      </div>
    </div>
  );
}
