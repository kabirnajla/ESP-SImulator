#pragma once
#include "Arduino.h"
#include "Wire.h"

#define SSD1306_WHITE 1
#define WHITE 1
#define SSD1306_BLACK 0
#define SSD1306_SWITCHCAPVCC 0x02

class Adafruit_SSD1306 {
public:
  Adafruit_SSD1306(int /*w*/ = 128, int /*h*/ = 64, TwoWire* /*wire*/ = &Wire, int /*rst*/ = -1) {}

  bool begin(uint8_t /*vcc*/ = SSD1306_SWITCHCAPVCC, uint8_t /*addr*/ = 0x3C) {
    std::ostringstream oss;
    oss << "{\"type\":\"oledBegin\",\"t\":" << SimHal::simTimeMs() << "}";
    SimHal::emitRaw(oss.str());
    return true;
  }

  void clearDisplay() {
    std::ostringstream oss;
    oss << "{\"type\":\"oledClear\",\"t\":" << SimHal::simTimeMs() << "}";
    SimHal::emitRaw(oss.str());
  }

  void setTextSize(uint8_t s) {
    std::ostringstream oss;
    oss << "{\"type\":\"oledTextSize\",\"t\":" << SimHal::simTimeMs()
        << ",\"size\":" << static_cast<int>(s) << "}";
    SimHal::emitRaw(oss.str());
  }

  void setTextColor(uint16_t /*c*/) {}

  void setCursor(int16_t x, int16_t y) {
    std::ostringstream oss;
    oss << "{\"type\":\"oledCursor\",\"t\":" << SimHal::simTimeMs()
        << ",\"x\":" << x << ",\"y\":" << y << "}";
    SimHal::emitRaw(oss.str());
  }

  void print(const String& s) { emitText(s.c_str()); }
  void print(const char* s) { emitText(s ? s : ""); }
  void print(int v) { emitText(std::to_string(v)); }
  void print(double v, int d = 2) {
    std::ostringstream oss;
    oss << std::fixed << std::setprecision(d) << v;
    emitText(oss.str());
  }
  void println(const String& s) { emitText(s.c_str()); }
  void println(const char* s) { emitText(s ? s : ""); }
  void println(int v) { emitText(std::to_string(v)); }
  void println(double v, int d = 2) { print(v, d); }

  void drawRect(int16_t x, int16_t y, int16_t w, int16_t h, uint16_t /*c*/ = 1) {
    emitRect(x, y, w, h, false);
  }
  void fillRect(int16_t x, int16_t y, int16_t w, int16_t h, uint16_t /*c*/ = 1) {
    emitRect(x, y, w, h, true);
  }
  void drawCircle(int16_t x, int16_t y, int16_t r, uint16_t /*c*/ = 1) {
    emitCircle(x, y, r, false);
  }
  void fillCircle(int16_t x, int16_t y, int16_t r, uint16_t /*c*/ = 1) {
    emitCircle(x, y, r, true);
  }
  void drawLine(int16_t x1, int16_t y1, int16_t x2, int16_t y2, uint16_t /*c*/ = 1) {
    std::ostringstream oss;
    oss << "{\"type\":\"oledLine\",\"t\":" << SimHal::simTimeMs()
        << ",\"x1\":" << x1 << ",\"y1\":" << y1
        << ",\"x2\":" << x2 << ",\"y2\":" << y2 << "}";
    SimHal::emitRaw(oss.str());
  }

  void display() {
    std::ostringstream oss;
    oss << "{\"type\":\"oledDisplay\",\"t\":" << SimHal::simTimeMs() << "}";
    SimHal::emitRaw(oss.str());
  }

private:
  void emitText(const std::string& t) {
    std::ostringstream oss;
    oss << "{\"type\":\"oledPrint\",\"t\":" << SimHal::simTimeMs()
        << ",\"text\":\"" << SimHal::jsonEscape(t) << "\"}";
    SimHal::emitRaw(oss.str());
  }
  void emitRect(int16_t x, int16_t y, int16_t w, int16_t h, bool fill) {
    std::ostringstream oss;
    oss << "{\"type\":\"oledRect\",\"t\":" << SimHal::simTimeMs()
        << ",\"x\":" << x << ",\"y\":" << y
        << ",\"w\":" << w << ",\"h\":" << h
        << ",\"fill\":" << (fill ? "true" : "false") << "}";
    SimHal::emitRaw(oss.str());
  }
  void emitCircle(int16_t x, int16_t y, int16_t r, bool fill) {
    std::ostringstream oss;
    oss << "{\"type\":\"oledCircle\",\"t\":" << SimHal::simTimeMs()
        << ",\"x\":" << x << ",\"y\":" << y
        << ",\"r\":" << r << ",\"fill\":" << (fill ? "true" : "false") << "}";
    SimHal::emitRaw(oss.str());
  }
};
