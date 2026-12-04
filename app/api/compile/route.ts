import { NextRequest, NextResponse } from 'next/server';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { CompileBoardId, CompileDiagnostic, CompileResult } from '@/lib/types';

export const runtime = 'nodejs';

const execFileAsync = promisify(execFile);

const MAX_CODE_BYTES = 65536;

interface BoardTargetInfo {
  id: CompileBoardId;
  label: string;
  fqbn: string;
  defineMacro: string;
  arch: 'esp32' | 'avr' | 'rp2040' | 'stm32';
  hasWifi: boolean;
  esp32InputOnlyCheck: boolean;
}

const BOARD_TARGETS: Record<CompileBoardId, BoardTargetInfo> = {
  esp32_devkit_v1: {
    id: 'esp32_devkit_v1',
    label: 'ESP32 DevKit V1 (DOIT)',
    fqbn: 'esp32:esp32:esp32doit-devkit-v1',
    defineMacro: 'ARDUINO_ESP32_DEV',
    arch: 'esp32',
    hasWifi: true,
    esp32InputOnlyCheck: true,
  },
  esp32_s3: {
    id: 'esp32_s3',
    label: 'ESP32-S3 DevKitC',
    fqbn: 'esp32:esp32:esp32s3',
    defineMacro: 'ARDUINO_ESP32S3_DEV',
    arch: 'esp32',
    hasWifi: true,
    esp32InputOnlyCheck: false,
  },
  esp32_c3: {
    id: 'esp32_c3',
    label: 'ESP32-C3 SuperMini',
    fqbn: 'esp32:esp32:esp32c3',
    defineMacro: 'ARDUINO_ESP32C3_DEV',
    arch: 'esp32',
    hasWifi: true,
    esp32InputOnlyCheck: false,
  },
  arduino_uno: {
    id: 'arduino_uno',
    label: 'Arduino Uno R3 (ATmega328P)',
    fqbn: 'arduino:avr:uno',
    defineMacro: 'ARDUINO_AVR_UNO',
    arch: 'avr',
    hasWifi: false,
    esp32InputOnlyCheck: false,
  },
  arduino_mega: {
    id: 'arduino_mega',
    label: 'Arduino Mega 2560',
    fqbn: 'arduino:avr:mega',
    defineMacro: 'ARDUINO_AVR_MEGA2560',
    arch: 'avr',
    hasWifi: false,
    esp32InputOnlyCheck: false,
  },
  arduino_nano: {
    id: 'arduino_nano',
    label: 'Arduino Nano',
    fqbn: 'arduino:avr:nano',
    defineMacro: 'ARDUINO_AVR_NANO',
    arch: 'avr',
    hasWifi: false,
    esp32InputOnlyCheck: false,
  },
  rpi_pico_w: {
    id: 'rpi_pico_w',
    label: 'Raspberry Pi Pico W (RP2040)',
    fqbn: 'rp2040:rp2040:rpipicow',
    defineMacro: 'ARDUINO_RASPBERRY_PI_PICO_W',
    arch: 'rp2040',
    hasWifi: true,
    esp32InputOnlyCheck: false,
  },
  stm32_bluepill: {
    id: 'stm32_bluepill',
    label: 'STM32F103 Blue Pill',
    fqbn: 'STMicroelectronics:stm32:GenF1',
    defineMacro: 'ARDUINO_BLUEPILL_F103C8',
    arch: 'stm32',
    hasWifi: false,
    esp32InputOnlyCheck: false,
  },
};

const ALLOWED_HEADERS = new Set([
  'Arduino.h',
  'Wire.h',
  'SPI.h',
  'SD.h',
  'FS.h',
  'DHT.h',
  'Servo.h',
  'ESP32Servo.h',
  'Adafruit_SSD1306.h',
  'Adafruit_GFX.h',
  'LiquidCrystal_I2C.h',
  'Adafruit_NeoPixel.h',
  'Adafruit_INA219.h',
  'WiFi.h',
  'esp_now.h',
  'esp_wifi.h',
  'math.h',
  'cmath',
  'stdint.h',
  'cstdint',
  'stdbool.h',
  'stdlib.h',
  'cstdlib',
  'stdio.h',
  'cstdio',
  'string.h',
  'cstring',
  'algorithm',
  'vector',
]);

// ---------------------------------------------------------------------------
// Arduino / ESP32 C++17 Compatibility Header Shims
// ---------------------------------------------------------------------------

const ARDUINO_H_SHIM = `#pragma once
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>

using byte = uint8_t;
using boolean = bool;
using std::isnan;
using std::isfinite;
using std::sin;
using std::cos;
using std::sqrt;
using std::pow;

#ifndef HIGH
#define HIGH 0x1
#endif
#ifndef LOW
#define LOW 0x0
#endif
#ifndef INPUT
#define INPUT 0x0
#endif
#ifndef OUTPUT
#define OUTPUT 0x1
#endif
#ifndef INPUT_PULLUP
#define INPUT_PULLUP 0x2
#endif
#ifndef LED_BUILTIN
#define LED_BUILTIN 2
#endif
#ifndef PI
#define PI 3.14159265358979323846
#endif
#ifndef A0
#define A0 36
#endif
#ifndef A1
#define A1 39
#endif
#ifndef A2
#define A2 34
#endif
#ifndef A3
#define A3 35
#endif
#ifndef SDA
#define SDA 21
#endif
#ifndef SCL
#define SCL 22
#endif
#ifndef DEC
#define DEC 10
#endif
#ifndef HEX
#define HEX 16
#endif
#ifndef OCT
#define OCT 8
#endif
#ifndef BIN
#define BIN 2
#endif

class IPAddress {
  uint8_t octets_[4]{0, 0, 0, 0};
public:
  IPAddress() = default;
  IPAddress(uint8_t a, uint8_t b, uint8_t c, uint8_t d) : octets_{a, b, c, d} {}
  uint8_t operator[](int index) const { return (index >= 0 && index < 4) ? octets_[index] : 0; }
};

class String {
  std::string s_;
public:
  String() = default;
  String(const char* c) : s_(c ? c : "") {}
  String(const std::string& s) : s_(s) {}
  String(char c) : s_(1, c) {}
  String(int v) : s_(std::to_string(v)) {}
  String(unsigned int v) : s_(std::to_string(v)) {}
  String(long v) : s_(std::to_string(v)) {}
  String(unsigned long v) : s_(std::to_string(v)) {}
  String(float v, unsigned int decimals = 2) {
    char buf[64];
    std::snprintf(buf, sizeof(buf), "%.*f", decimals, static_cast<double>(v));
    s_ = buf;
  }
  String(double v, unsigned int decimals = 2) {
    char buf[64];
    std::snprintf(buf, sizeof(buf), "%.*f", decimals, v);
    s_ = buf;
  }
  const char* c_str() const { return s_.c_str(); }
  size_t length() const { return s_.size(); }
  int toInt() const { return std::atoi(s_.c_str()); }
  float toFloat() const { return static_cast<float>(std::atof(s_.c_str())); }
  void trim() {}
  String& operator+=(const String& rhs) { s_ += rhs.s_; return *this; }
  String& operator+=(const char* rhs) { if (rhs) s_ += rhs; return *this; }
  String& operator+=(char rhs) { s_ += rhs; return *this; }
  String& operator+=(int rhs) { s_ += std::to_string(rhs); return *this; }
  String& operator+=(float rhs) { s_ += std::to_string(rhs); return *this; }
  bool operator==(const String& rhs) const { return s_ == rhs.s_; }
  bool operator==(const char* rhs) const { return rhs && s_ == rhs; }
  bool operator!=(const String& rhs) const { return s_ != rhs.s_; }
  friend String operator+(const String& a, const String& b) { return String(a.s_ + b.s_); }
  friend String operator+(const String& a, const char* b) { return String(a.s_ + (b ? b : "")); }
  friend String operator+(const char* a, const String& b) { return String(std::string(a ? a : "") + b.s_); }
  friend String operator+(const String& a, int b) { return String(a.s_ + std::to_string(b)); }
  friend String operator+(const String& a, long b) { return String(a.s_ + std::to_string(b)); }
  friend String operator+(const String& a, unsigned long b) { return String(a.s_ + std::to_string(b)); }
  friend String operator+(const String& a, float b) { return String(a.s_ + std::to_string(b)); }
  friend String operator+(const String& a, double b) { return String(a.s_ + std::to_string(b)); }
};

class Print {
public:
  virtual ~Print() = default;
  size_t print(const char*) { return 0; }
  size_t print(const String&) { return 0; }
  size_t print(char) { return 0; }
  size_t print(int, int = DEC) { return 0; }
  size_t print(unsigned int, int = DEC) { return 0; }
  size_t print(long, int = DEC) { return 0; }
  size_t print(unsigned long, int = DEC) { return 0; }
  size_t print(const IPAddress&) { return 0; }
  size_t print(double, int = 2) { return 0; }
  size_t print(float, int = 2) { return 0; }
  size_t println() { return 0; }
  size_t println(const IPAddress&) { return 0; }
  size_t println(const char*) { return 0; }
  size_t println(const String&) { return 0; }
  size_t println(char) { return 0; }
  size_t println(int, int = DEC) { return 0; }
  size_t println(unsigned int, int = DEC) { return 0; }
  size_t println(long, int = DEC) { return 0; }
  size_t println(unsigned long, int = DEC) { return 0; }
  size_t println(double, int = 2) { return 0; }
  size_t println(float, int = 2) { return 0; }
  int printf(const char*, ...) { return 0; }
};

class HardwareSerial : public Print {
public:
  void begin(unsigned long) {}
  void end() {}
  int available() { return 0; }
  int read() { return -1; }
  String readString() { return String(); }
  String readStringUntil(char) { return String(); }
  explicit operator bool() const { return true; }
};

extern HardwareSerial Serial;

void pinMode(uint8_t pin, uint8_t mode);
void digitalWrite(uint8_t pin, uint8_t val);
int digitalRead(uint8_t pin);
int analogRead(uint8_t pin);
void analogWrite(uint8_t pin, int val);
void analogReadResolution(uint8_t bits);

void ledcSetup(uint8_t chan, double freq, uint8_t bit_num);
void ledcAttachPin(uint8_t pin, uint8_t chan);
void ledcWrite(uint8_t chan, uint32_t duty);
double ledcWriteTone(uint8_t chan, double freq);
void tone(uint8_t pin, unsigned int frequency, unsigned long duration = 0);
void noTone(uint8_t pin);

unsigned long pulseIn(uint8_t pin, uint8_t state, unsigned long timeout = 1000000UL);
void delay(unsigned long ms);
void delayMicroseconds(unsigned int us);
unsigned long millis();
unsigned long micros();

long map(long x, long in_min, long in_max, long out_min, long out_max);
long random(long howbig);
long random(long howsmall, long howbig);
void randomSeed(unsigned long seed);

template <typename T, typename A, typename B>
inline T constrain(T x, A a, B b) {
  return x < static_cast<T>(a) ? static_cast<T>(a) : (x > static_cast<T>(b) ? static_cast<T>(b) : x);
}
template <typename A, typename B>
inline auto min(A a, B b) -> decltype(a < b ? a : b) { return a < b ? a : b; }
template <typename A, typename B>
inline auto max(A a, B b) -> decltype(a > b ? a : b) { return a > b ? a : b; }
template <typename T>
inline T abs(T x) { return x < 0 ? -x : x; }

void setup();
void loop();
`;

const SHIM_HEADERS: Record<string, string> = {
  'Arduino.h': ARDUINO_H_SHIM,
  'Wire.h': `#pragma once
#include "Arduino.h"
class TwoWire {
public:
  bool begin(int sda = -1, int scl = -1, uint32_t freq = 100000) { (void)sda; (void)scl; (void)freq; return true; }
  void beginTransmission(uint8_t addr) { (void)addr; }
  uint8_t endTransmission(bool stop = true) { (void)stop; return 0; }
  size_t write(uint8_t v) { (void)v; return 1; }
  uint8_t requestFrom(uint8_t addr, uint8_t qty) { (void)addr; (void)qty; return 0; }
  int available() { return 0; }
  int read() { return 0; }
};
extern TwoWire Wire;
`,
  'SPI.h': `#pragma once
#include "Arduino.h"
class SPIClass {
public:
  void begin(int8_t sck = -1, int8_t miso = -1, int8_t mosi = -1, int8_t ss = -1) {
    (void)sck; (void)miso; (void)mosi; (void)ss;
  }
  uint8_t transfer(uint8_t data) { return data; }
};
extern SPIClass SPI;
`,
  'FS.h': `#pragma once
#include "Arduino.h"
#ifndef FILE_READ
#define FILE_READ "r"
#endif
#ifndef FILE_WRITE
#define FILE_WRITE "w"
#endif
#ifndef FILE_APPEND
#define FILE_APPEND "a"
#endif
class File : public Print {
public:
  File() = default;
  explicit operator bool() const { return true; }
  int available() { return 0; }
  int read() { return -1; }
  String readString() { return String(); }
  bool seek(uint32_t pos) { (void)pos; return true; }
  uint32_t position() const { return 0; }
  uint32_t size() const { return 0; }
  const char* name() const { return ""; }
  void flush() {}
  void close() {}
};
`,
  'SD.h': `#pragma once
#include "FS.h"
#include "SPI.h"
class SDFS {
public:
  bool begin(uint8_t ssPin = 5) { (void)ssPin; return true; }
  File open(const char* path, const char* mode = FILE_READ) { (void)path; (void)mode; return File(); }
  File open(const String& path, const char* mode = FILE_READ) { (void)path; (void)mode; return File(); }
  File open(const char* path, int mode) { (void)path; (void)mode; return File(); }
  bool exists(const char* path) { (void)path; return false; }
  bool exists(const String& path) { (void)path; return false; }
  bool remove(const char* path) { (void)path; return false; }
  bool remove(const String& path) { (void)path; return false; }
  bool rename(const char* from, const char* to) { (void)from; (void)to; return true; }
  bool rename(const String& from, const String& to) { (void)from; (void)to; return true; }
  bool mkdir(const char* path) { (void)path; return true; }
  bool rmdir(const char* path) { (void)path; return true; }
};
extern SDFS SD;
`,
  'DHT.h': `#pragma once
#include "Arduino.h"
#define DHT11 11
#define DHT22 22
#define DHT21 21
class DHT {
public:
  DHT(uint8_t pin, uint8_t type, uint8_t count = 6) { (void)pin; (void)type; (void)count; }
  void begin() {}
  float readTemperature(bool S = false, bool force = false) { (void)S; (void)force; return 25.0f; }
  float readHumidity(bool force = false) { (void)force; return 50.0f; }
  float computeHeatIndex(float temp, float hum, bool isFahrenheit = true) { (void)temp; (void)hum; (void)isFahrenheit; return temp; }
};
`,
  'Servo.h': `#pragma once
#include "Arduino.h"
class Servo {
public:
  uint8_t attach(int pin, int minUs = 544, int maxUs = 2400) { (void)pin; (void)minUs; (void)maxUs; return 0; }
  void detach() {}
  void write(int value) { (void)value; }
  void writeMicroseconds(int value) { (void)value; }
  int read() const { return 90; }
  int readMicroseconds() const { return 1500; }
  bool attached() const { return true; }
};
`,
  'ESP32Servo.h': `#pragma once
#include "Servo.h"
`,
  'Adafruit_GFX.h': `#pragma once
#include "Arduino.h"
#define WHITE 1
#define BLACK 0
#define SSD1306_WHITE 1
#define SSD1306_BLACK 0
class Adafruit_GFX : public Print {
public:
  void setTextSize(uint8_t s) { (void)s; }
  void setTextColor(uint16_t c, uint16_t bg = 0) { (void)c; (void)bg; }
  void setCursor(int16_t x, int16_t y) { (void)x; (void)y; }
  void drawPixel(int16_t x, int16_t y, uint16_t c) { (void)x; (void)y; (void)c; }
  void drawLine(int16_t x0, int16_t y0, int16_t x1, int16_t y1, uint16_t c = 1) { (void)x0; (void)y0; (void)x1; (void)y1; (void)c; }
  void drawRect(int16_t x, int16_t y, int16_t w, int16_t h, uint16_t c = 1) { (void)x; (void)y; (void)w; (void)h; (void)c; }
  void fillRect(int16_t x, int16_t y, int16_t w, int16_t h, uint16_t c = 1) { (void)x; (void)y; (void)w; (void)h; (void)c; }
  void drawCircle(int16_t x, int16_t y, int16_t r, uint16_t c = 1) { (void)x; (void)y; (void)r; (void)c; }
  void fillCircle(int16_t x, int16_t y, int16_t r, uint16_t c = 1) { (void)x; (void)y; (void)r; (void)c; }
};
`,
  'Adafruit_SSD1306.h': `#pragma once
#include "Adafruit_GFX.h"
#include "Wire.h"
#define SSD1306_SWITCHCAPVCC 0x02
class Adafruit_SSD1306 : public Adafruit_GFX {
public:
  Adafruit_SSD1306(uint8_t w, uint8_t h, TwoWire* twi = &Wire, int8_t rst = -1) {
    (void)w; (void)h; (void)twi; (void)rst;
  }
  bool begin(uint8_t vcs = SSD1306_SWITCHCAPVCC, uint8_t addr = 0x3C) { (void)vcs; (void)addr; return true; }
  void clearDisplay() {}
  void display() {}
};
`,
  'LiquidCrystal_I2C.h': `#pragma once
#include "Arduino.h"
#include "Wire.h"
class LiquidCrystal_I2C : public Print {
public:
  LiquidCrystal_I2C(uint8_t addr, uint8_t cols, uint8_t rows) { (void)addr; (void)cols; (void)rows; }
  void init() {}
  void begin(uint8_t cols = 16, uint8_t rows = 2) { (void)cols; (void)rows; }
  void backlight() {}
  void noBacklight() {}
  void display() {}
  void noDisplay() {}
  void cursor() {}
  void noCursor() {}
  void blink() {}
  void noBlink() {}
  void clear() {}
  void home() {}
  void setCursor(uint8_t col, uint8_t row) { (void)col; (void)row; }
};
`,
  'Adafruit_NeoPixel.h': `#pragma once
#include "Arduino.h"
#define NEO_GRB 0x06
#define NEO_RGB 0x09
#define NEO_KHZ800 0x0000
#define NEO_KHZ400 0x0100
class Adafruit_NeoPixel {
public:
  Adafruit_NeoPixel(uint16_t n, int16_t p = 6, uint16_t t = NEO_GRB + NEO_KHZ800) {
    (void)n; (void)p; (void)t;
  }
  void begin() {}
  void show() {}
  void clear() {}
  void setBrightness(uint8_t b) { (void)b; }
  uint16_t numPixels() const { return 8; }
  static uint32_t Color(uint8_t r, uint8_t g, uint8_t b) {
    return (uint32_t(r) << 16) | (uint32_t(g) << 8) | uint32_t(b);
  }
  void setPixelColor(uint16_t n, uint32_t c) { (void)n; (void)c; }
  void setPixelColor(uint16_t n, uint8_t r, uint8_t g, uint8_t b) { (void)n; (void)r; (void)g; (void)b; }
};
`,
  'Adafruit_INA219.h': `#pragma once
#include "Arduino.h"
#include "Wire.h"
class Adafruit_INA219 {
public:
  explicit Adafruit_INA219(uint8_t addr = 0x40) { (void)addr; }
  bool begin(TwoWire* theWire = &Wire) { (void)theWire; return true; }
  float getBusVoltage_V() { return 5.0f; }
  float getShuntVoltage_mV() { return 1.0f; }
  float getCurrent_mA() { return 100.0f; }
  float getPower_mW() { return 500.0f; }
};
`,
  'WiFi.h': `#pragma once
#include "Arduino.h"
#define WL_IDLE_STATUS 0
#define WL_NO_SSID_AVAIL 1
#define WL_SCAN_COMPLETED 2
#define WL_CONNECTED 3
#define WL_CONNECT_FAILED 4
#define WL_CONNECTION_LOST 5
#define WL_DISCONNECTED 6
#define WIFI_OFF 0
#define WIFI_STA 1
#define WIFI_AP 2
#define WIFI_AP_STA 3
class WiFiClass {
public:
  bool mode(int m) { (void)m; return true; }
  bool config(IPAddress local_ip, IPAddress gateway = IPAddress(), IPAddress subnet = IPAddress(), IPAddress dns1 = IPAddress()) {
    (void)local_ip; (void)gateway; (void)subnet; (void)dns1; return true;
  }
  int begin(const char* ssid, const char* pass = nullptr) { (void)ssid; (void)pass; return WL_CONNECTED; }
  bool softAP(const char* ssid, const char* pass = nullptr, int ch = 1, int ssid_hidden = 0, int max_conn = 4) {
    (void)ssid; (void)pass; (void)ch; (void)ssid_hidden; (void)max_conn; return true;
  }
  IPAddress softAPIP() { return IPAddress(192, 168, 4, 1); }
  bool softAPdisconnect(bool wifioff = false) { (void)wifioff; return true; }
  bool disconnect(bool wifioff = false, bool eraseap = false) { (void)wifioff; (void)eraseap; return true; }
  bool reconnect() { return true; }
  int scanNetworks(bool async = false, bool show_hidden = false) { (void)async; (void)show_hidden; return 1; }
  String SSID(uint8_t idx = 0) { (void)idx; return String("ESP32_Lab_WiFi"); }
  int32_t RSSI(uint8_t idx = 0) { (void)idx; return -52; }
  int status() { return WL_CONNECTED; }
  IPAddress localIP() { return IPAddress(192, 168, 1, 42); }
  String macAddress() { return String("24:0A:C4:00:00:01"); }
};
extern WiFiClass WiFi;
`,
  'esp_wifi.h': `#pragma once
#include "Arduino.h"
`,
  'esp_now.h': `#pragma once
#include "Arduino.h"
#define ESP_OK 0
#define ESP_FAIL -1
typedef int esp_err_t;
typedef enum {
  ESP_NOW_SEND_SUCCESS = 0,
  ESP_NOW_SEND_FAIL
} esp_now_send_status_t;
typedef struct esp_now_recv_info {
  uint8_t *src_addr;
  uint8_t *des_addr;
} esp_now_recv_info_t;
typedef struct esp_now_peer_info {
  uint8_t peer_addr[6];
  uint8_t channel;
  bool encrypt;
} esp_now_peer_info_t;
inline esp_err_t esp_now_init() { return ESP_OK; }
inline esp_err_t esp_now_add_peer(const uint8_t* mac, int ch = 1) { (void)mac; (void)ch; return ESP_OK; }
inline esp_err_t esp_now_add_peer(const esp_now_peer_info_t* peer) { (void)peer; return ESP_OK; }
template <typename T>
inline esp_err_t esp_now_send(const uint8_t* mac, const T& data, size_t len = 0) { (void)mac; (void)data; (void)len; return ESP_OK; }
inline esp_err_t esp_now_send(const uint8_t* mac, const uint8_t* data, size_t len) { (void)mac; (void)data; (void)len; return ESP_OK; }
template <typename Cb>
inline esp_err_t esp_now_register_recv_cb(Cb cb) { (void)cb; return ESP_OK; }
template <typename Cb>
inline esp_err_t esp_now_register_send_cb(Cb cb) { (void)cb; return ESP_OK; }
`,
};

// ---------------------------------------------------------------------------
// Preprocessor & Security Validator + Auto-Prototyping (Arduino .ino style)
// ---------------------------------------------------------------------------

function validatePreprocessorDirectives(code: string): CompileDiagnostic[] {
  const diagnostics: CompileDiagnostic[] = [];
  const lines = code.split(/\r?\n/);

  lines.forEach((raw, idx) => {
    const lineNum = idx + 1;
    const trimmed = raw.trim();
    if (!trimmed.startsWith('#')) return;

    if (/^#\s*(embed|line)\b/.test(trimmed)) {
      diagnostics.push({
        line: lineNum,
        col: 1,
        severity: 'error',
        source: 'compiler',
        message: 'Directive #embed / #line is not allowed in sketch source.',
      });
      return;
    }

    const incMatch = trimmed.match(/^#\s*include\s*([<"])([^>"]+)[>"]/);
    if (incMatch) {
      const header = incMatch[2].trim();
      if (
        header.includes('..') ||
        header.includes('/') ||
        header.includes('\\') ||
        !ALLOWED_HEADERS.has(header)
      ) {
        diagnostics.push({
          line: lineNum,
          col: 1,
          severity: 'error',
          source: 'compiler',
          message: `Unsupported or disallowed header '#include <${header}>'. Supported libraries: Arduino.h, Wire.h, SPI.h, SD.h, DHT.h, Servo.h, ESP32Servo.h, Adafruit_SSD1306.h, LiquidCrystal_I2C.h, Adafruit_NeoPixel.h, Adafruit_INA219.h, WiFi.h.`,
        });
      }
    }
  });

  return diagnostics;
}

function extractArduinoFunctionPrototypes(code: string): string[] {
  const protos: string[] = [];
  const fnRe =
    /^(?:void|int|long|unsigned\s+long|float|double|bool|boolean|String|uint8_t|uint16_t|uint32_t|int32_t|char)\s+([A-Za-z_]\w*)\s*\(([^;{}]*)\)\s*\{/gm;
  let m: RegExpExecArray | null;
  while ((m = fnRe.exec(code)) !== null) {
    const name = m[1];
    if (name === 'setup' || name === 'loop') continue;
    const sig = m[0].slice(0, -1).trim();
    protos.push(`${sig};`);
  }
  return protos;
}

// ---------------------------------------------------------------------------
// Board-Specific Hardware Electrical Static Analysis
// ---------------------------------------------------------------------------

function runBoardHardwareChecks(code: string, target: BoardTargetInfo): CompileDiagnostic[] {
  const diagnostics: CompileDiagnostic[] = [];
  const lines = code.split(/\r?\n/);

  // Require setup() and loop() like real Arduino builds
  if (!/\bvoid\s+setup\s*\(\s*(?:void)?\s*\)/.test(code)) {
    diagnostics.push({
      line: 1,
      col: 1,
      severity: 'error',
      source: 'board_check',
      message: `Missing 'void setup()' entry point required for ${target.label}.`,
    });
  }
  if (!/\bvoid\s+loop\s*\(\s*(?:void)?\s*\)/.test(code)) {
    diagnostics.push({
      line: 1,
      col: 1,
      severity: 'error',
      source: 'board_check',
      message: `Missing 'void loop()' entry point required for ${target.label}.`,
    });
  }

  // Enforce real board architecture & Wi-Fi hardware compatibility
  lines.forEach((raw, idx) => {
    const stripped = raw.replace(/\/\/.*$/, '');
    const lineNum = idx + 1;
    const incM = stripped.match(/^\s*#\s*include\s*[<"]([^>"]+)[>"]/);
    if (incM) {
      const hdr = incM[1].trim();
      if ((hdr === 'esp_now.h' || hdr === 'esp_wifi.h' || hdr === 'ESP32Servo.h') && target.arch !== 'esp32') {
        diagnostics.push({
          line: lineNum,
          col: 1,
          severity: 'error',
          source: 'board_check',
          message: `'#include <${hdr}>' requires an ESP32 target and is NOT supported on ${target.label}.`,
        });
      }
      if (hdr === 'WiFi.h' && !target.hasWifi) {
        diagnostics.push({
          line: lineNum,
          col: 1,
          severity: 'error',
          source: 'board_check',
          message: `'#include <WiFi.h>' requires a Wi-Fi-capable board and is NOT supported on ${target.label}.`,
        });
      }
    }
    if (target.arch !== 'esp32') {
      const espApiM = stripped.match(/\b(esp_now_init|esp_now_add_peer|esp_now_send|esp_now_register_recv_cb|ledcSetup|ledcAttachPin|ledcWrite|ledcWriteTone)\s*\(/);
      if (espApiM) {
        diagnostics.push({
          line: lineNum,
          col: (espApiM.index ?? 0) + 1,
          severity: 'error',
          source: 'board_check',
          message: `ESP32-only API '${espApiM[1]}()' is NOT available on ${target.label}.`,
        });
      }
    }
    if (!target.hasWifi) {
      const wifiM = stripped.match(/\bWiFi\s*\./);
      if (wifiM) {
        diagnostics.push({
          line: lineNum,
          col: (wifiM.index ?? 0) + 1,
          severity: 'error',
          source: 'board_check',
          message: `WiFi hardware API is NOT available on ${target.label} (board has no Wi-Fi radio).`,
        });
      }
    }
  });

  if (!target.esp32InputOnlyCheck) return diagnostics;

  // Collect simple integer constants (#define PIN 34 / const int PIN = 34;)
  const constPins = new Map<string, number>();
  for (const raw of lines) {
    const defM = raw.match(/^\s*#\s*define\s+([A-Za-z_]\w*)\s+(\d+)\b/);
    if (defM) constPins.set(defM[1], Number(defM[2]));
    const varM = raw.match(
      /^\s*(?:const\s+)?(?:int|uint8_t|byte)\s+([A-Za-z_]\w*)\s*=\s*(\d+)\s*;/,
    );
    if (varM) constPins.set(varM[1], Number(varM[2]));
  }

  const resolvePinToken = (tok: string): number | null => {
    const clean = tok.trim();
    if (/^\d+$/.test(clean)) return Number(clean);
    return constPins.get(clean) ?? null;
  };

  const INPUT_ONLY = new Set([34, 35, 36, 39]);
  const FLASH_PINS = new Set([6, 7, 8, 9, 10, 11]);

  lines.forEach((raw, idx) => {
    const stripped = raw.replace(/\/\/.*$/, '');
    const lineNum = idx + 1;

    const pinModeRe = /\bpinMode\s*\(\s*([^,]+),\s*(OUTPUT|INPUT_PULLUP)\s*\)/g;
    let m: RegExpExecArray | null;
    while ((m = pinModeRe.exec(stripped)) !== null) {
      const pin = resolvePinToken(m[1]);
      if (pin !== null && INPUT_ONLY.has(pin)) {
        diagnostics.push({
          line: lineNum,
          col: m.index + 1,
          severity: 'warning',
          source: 'board_check',
          message: `ESP32 GPIO${pin} is INPUT-ONLY (no output driver or internal pull-up): pinMode(${m[1].trim()}, ${m[2]}) will not work on real ESP32 silicon.`,
        });
      } else if (pin !== null && FLASH_PINS.has(pin)) {
        diagnostics.push({
          line: lineNum,
          col: m.index + 1,
          severity: 'warning',
          source: 'board_check',
          message: `ESP32 GPIO${pin} is wired internally to SPI Flash (GPIO 6–11) and must not be used as general I/O.`,
        });
      }
    }

    const outCallRe = /\b(digitalWrite|analogWrite|ledcAttachPin|tone)\s*\(\s*([^,)]+)/g;
    while ((m = outCallRe.exec(stripped)) !== null) {
      const pin = resolvePinToken(m[2]);
      if (pin !== null && INPUT_ONLY.has(pin)) {
        diagnostics.push({
          line: lineNum,
          col: m.index + 1,
          severity: 'warning',
          source: 'board_check',
          message: `ESP32 GPIO${pin} is INPUT-ONLY (34/35/36/39): ${m[1]}(${m[2].trim()}, ...) cannot drive HIGH/PWM on ESP32.`,
        });
      }
    }
  });

  return diagnostics;
}

function parseGccDiagnostics(stderr: string, tmpDir: string): {
  diagnostics: CompileDiagnostic[];
  cleanLog: string;
} {
  const escapedDir = tmpDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const cleanLog = stderr
    .replace(new RegExp(`${escapedDir}/?`, 'g'), '')
    .trim();

  const diagnostics: CompileDiagnostic[] = [];
  const lineRe = /^sketch\.ino:(\d+):(\d+):\s+(fatal error|error|warning):\s+(.+)$/;

  for (const rawLine of cleanLog.split(/\r?\n/)) {
    const m = rawLine.match(lineRe);
    if (m) {
      diagnostics.push({
        line: Number(m[1]),
        col: Number(m[2]),
        severity: m[3] === 'warning' ? 'warning' : 'error',
        source: 'compiler',
        message: m[4].trim(),
      });
    }
  }

  return { diagnostics, cleanLog };
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const startedAt = Date.now();
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: 'Invalid JSON request body.' },
      { status: 400 },
    );
  }

  if (!body || typeof body !== 'object') {
    return NextResponse.json({ error: 'Request body must be a JSON object.' }, { status: 400 });
  }

  const { code, board } = body as { code?: unknown; board?: unknown };
  if (typeof code !== 'string' || code.trim().length === 0) {
    return NextResponse.json({ error: 'Field "code" must be a non-empty string.' }, { status: 400 });
  }
  if (Buffer.byteLength(code, 'utf8') > MAX_CODE_BYTES) {
    return NextResponse.json(
      { error: `Sketch exceeds maximum allowed size of ${MAX_CODE_BYTES} bytes.` },
      { status: 413 },
    );
  }

  const boardId: CompileBoardId =
    typeof board === 'string' && board in BOARD_TARGETS
      ? (board as CompileBoardId)
      : 'esp32_devkit_v1';
  const target = BOARD_TARGETS[boardId];

  const preprocDiagnostics = validatePreprocessorDirectives(code);
  const boardDiagnostics = runBoardHardwareChecks(code, target);

  if (preprocDiagnostics.length > 0) {
    const res: CompileResult = {
      ok: false,
      compilerEngine: 'g++',
      board: target.id,
      boardLabel: target.label,
      fqbn: target.fqbn,
      durationMs: Date.now() - startedAt,
      diagnostics: [...preprocDiagnostics, ...boardDiagnostics],
      rawLog: preprocDiagnostics.map((d) => `sketch.ino:${d.line ?? 1}:${d.col ?? 1}: error: ${d.message}`).join('\n'),
    };
    return NextResponse.json(res, { status: 200 });
  }

  let tmpDir = '';
  try {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'esp32-compile-'));

    // Write curated Arduino / ESP32 shim headers into isolated temp directory
    await Promise.all(
      Object.entries(SHIM_HEADERS).map(([fname, content]) =>
        writeFile(path.join(tmpDir, fname), content, 'utf8'),
      ),
    );

    const protos = extractArduinoFunctionPrototypes(code);
    const wrappedCpp = [
      `#define ${target.defineMacro} 1`,
      '#include "Arduino.h"',
      ...protos,
      '#line 1 "sketch.ino"',
      code,
      '',
    ].join('\n');

    const sketchPath = path.join(tmpDir, 'sketch.cpp');
    await writeFile(sketchPath, wrappedCpp, 'utf8');

    let gccStderr = '';
    let compilerFailed = false;
    try {
      const out = await execFileAsync(
        '/usr/bin/g++',
        [
          '-fsyntax-only',
          '-std=gnu++17',
          '-Wall',
          '-Wextra',
          '-Wno-unused-parameter',
          '-Wno-unused-variable',
          '-fno-diagnostics-color',
          '-I',
          tmpDir,
          sketchPath,
        ],
        {
          shell: false,
          timeout: 6000,
          maxBuffer: 512 * 1024,
        },
      );
      gccStderr = out.stderr || '';
    } catch (err: any) {
      compilerFailed = true;
      gccStderr = typeof err?.stderr === 'string' ? err.stderr : String(err?.message ?? 'Compiler error');
    }

    const { diagnostics: gccDiags, cleanLog } = parseGccDiagnostics(gccStderr, tmpDir);
    const allDiagnostics = [...gccDiags, ...boardDiagnostics];
    const hasErrors =
      compilerFailed || allDiagnostics.some((d) => d.severity === 'error');

    // If g++ returned non-zero without a standard sketch.ino line match, surface a fallback error
    if (compilerFailed && gccDiags.filter((d) => d.severity === 'error').length === 0) {
      allDiagnostics.unshift({
        line: 1,
        col: 1,
        severity: 'error',
        source: 'compiler',
        message: cleanLog.split('\n')[0] || 'C++ syntax compilation failed.',
      });
    }

    const result: CompileResult = {
      ok: !hasErrors,
      compilerEngine: 'g++',
      board: target.id,
      boardLabel: target.label,
      fqbn: target.fqbn,
      durationMs: Date.now() - startedAt,
      diagnostics: allDiagnostics,
      rawLog: cleanLog,
    };

    return NextResponse.json(result, { status: 200 });
  } catch (err: any) {
    return NextResponse.json(
      { error: 'Internal compiler error while verifying sketch.' },
      { status: 500 },
    );
  } finally {
    if (tmpDir) {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}
