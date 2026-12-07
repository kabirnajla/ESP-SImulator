#pragma once
#include "Arduino.h"

class LiquidCrystal_I2C {
private:
  uint8_t addr_;
  uint8_t cols_;
  uint8_t rows_;

public:
  LiquidCrystal_I2C(uint8_t addr = 0x27, uint8_t cols = 16, uint8_t rows = 2)
      : addr_(addr), cols_(cols), rows_(rows) {}

  void init() {
    std::ostringstream oss;
    oss << "{\"type\":\"lcdInit\",\"t\":" << SimHal::simTimeMs() << "}";
    SimHal::emitRaw(oss.str());
  }
  void begin(uint8_t /*cols*/ = 16, uint8_t /*rows*/ = 2) { init(); }
  void backlight() {}
  void noBacklight() {}

  void clear() {
    std::ostringstream oss;
    oss << "{\"type\":\"lcdClear\",\"t\":" << SimHal::simTimeMs() << "}";
    SimHal::emitRaw(oss.str());
  }

  void setCursor(uint8_t col, uint8_t row) {
    std::ostringstream oss;
    oss << "{\"type\":\"lcdCursor\",\"t\":" << SimHal::simTimeMs()
        << ",\"col\":" << static_cast<int>(col)
        << ",\"row\":" << static_cast<int>(row) << "}";
    SimHal::emitRaw(oss.str());
  }

  void print(const String& s) { emitText(s.c_str()); }
  void print(const char* s) { emitText(s ? s : ""); }
  void print(int v) { emitText(std::to_string(v)); }
  void print(long v) { emitText(std::to_string(v)); }
  void print(double v, int digits = 2) {
    std::ostringstream oss;
    oss << std::fixed << std::setprecision(digits) << v;
    emitText(oss.str());
  }

private:
  void emitText(const std::string& t) {
    std::ostringstream oss;
    oss << "{\"type\":\"lcdPrint\",\"t\":" << SimHal::simTimeMs()
        << ",\"text\":\"" << SimHal::jsonEscape(t) << "\"}";
    SimHal::emitRaw(oss.str());
  }
};
