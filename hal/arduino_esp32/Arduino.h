#pragma once
#include <cstdint>
#include <cstddef>
#include <cstring>
#include <cstdio>
#include <cstdlib>
#include <cmath>
#include <string>
#include <vector>
#include <algorithm>
#include <sstream>
#include <iomanip>

#define INPUT 0
#define OUTPUT 1
#define INPUT_PULLUP 2
#define HIGH 1
#define LOW 0
#define LED_BUILTIN 2

#define DEC 10
#define HEX 16
#define OCT 8
#define BIN 2

#define A0 36
#define A1 39
#define A2 34
#define A3 35
#define A4 32
#define A5 33

typedef uint8_t byte;
typedef uint16_t word;
typedef bool boolean;

namespace SimHal {
  struct Config {
    double temperatureC = 27.5;
    double humidityPct = 62.0;
    double distanceCm = 35.0;
    double lightLux = 450.0;
    int analogValues[48] = {0};
    int digitalValues[48] = {0};
    std::vector<int> i2cAckAddrs;
  };

  inline Config& config() {
    static Config c;
    return c;
  }

  inline uint64_t& simTimeMs() {
    static uint64_t t = 0;
    return t;
  }

  inline std::vector<std::string>& eventLog() {
    static std::vector<std::string> ev;
    return ev;
  }

  inline bool canEmit() {
    return eventLog().size() < 2000 && simTimeMs() <= 15000;
  }

  inline std::string jsonEscape(const std::string& s) {
    std::string out;
    out.reserve(s.size() + 8);
    for (unsigned char ch : s) {
      switch (ch) {
        case '"': out += "\\\""; break;
        case '\\': out += "\\\\"; break;
        case '\n': out += "\\n"; break;
        case '\r': out += "\\r"; break;
        case '\t': out += "\\t"; break;
        default:
          if (ch < 0x20) {
            char buf[8];
            std::snprintf(buf, sizeof(buf), "\\u%04x", ch);
            out += buf;
          } else {
            out += static_cast<char>(ch);
          }
      }
    }
    return out;
  }

  inline void emitRaw(const std::string& json) {
    if (canEmit()) {
      eventLog().push_back(json);
    }
  }
}

class String {
private:
  std::string data_;
public:
  String() = default;
  String(const char* s) : data_(s ? s : "") {}
  String(const std::string& s) : data_(s) {}
  String(char c) : data_(1, c) {}
  String(int v) : data_(std::to_string(v)) {}
  String(unsigned int v) : data_(std::to_string(v)) {}
  String(long v) : data_(std::to_string(v)) {}
  String(unsigned long v) : data_(std::to_string(v)) {}
  String(double v, int decimals = 2) {
    std::ostringstream oss;
    oss << std::fixed << std::setprecision(decimals) << v;
    data_ = oss.str();
  }
  const char* c_str() const { return data_.c_str(); }
  int length() const { return static_cast<int>(data_.size()); }
  char charAt(int i) const { return (i >= 0 && i < length()) ? data_[i] : '\0'; }
  int indexOf(const char* sub) const {
    if (!sub) return -1;
    auto pos = data_.find(sub);
    return pos == std::string::npos ? -1 : static_cast<int>(pos);
  }
  String substring(int start) const {
    if (start < 0) start = 0;
    if (start >= length()) return String("");
    return String(data_.substr(start));
  }
  String substring(int start, int end) const {
    if (start < 0) start = 0;
    if (end > length()) end = length();
    if (start >= end) return String("");
    return String(data_.substr(start, end - start));
  }
  int toInt() const { return std::atoi(data_.c_str()); }
  float toFloat() const { return static_cast<float>(std::atof(data_.c_str())); }
  String operator+(const String& o) const { return String(data_ + o.data_); }
  String operator+(const char* o) const { return String(data_ + (o ? o : "")); }
  String& operator+=(const String& o) { data_ += o.data_; return *this; }
  String& operator+=(const char* o) { if (o) data_ += o; return *this; }
  bool operator==(const String& o) const { return data_ == o.data_; }
  bool operator!=(const String& o) const { return data_ != o.data_; }
  friend String operator+(const char* lhs, const String& rhs) {
    return String(std::string(lhs ? lhs : "") + rhs.data_);
  }
};

class SerialClass {
public:
  void begin(long /*baud*/) {}
  void flush() {}
  int available() { return 0; }
  int read() { return -1; }

  void print(const String& s) { emitSerial(s.c_str(), false); }
  void print(const char* s) { emitSerial(s ? s : "", false); }
  void print(char c) { char b[2] = {c, 0}; emitSerial(b, false); }
  void print(int v, int base = DEC) { emitInt(v, base, false); }
  void print(unsigned int v, int base = DEC) { emitUint(v, base, false); }
  void print(long v, int base = DEC) { emitInt(static_cast<long long>(v), base, false); }
  void print(unsigned long v, int base = DEC) { emitUint(static_cast<unsigned long long>(v), base, false); }
  void print(double v, int digits = 2) {
    std::ostringstream oss;
    oss << std::fixed << std::setprecision(digits) << v;
    emitSerial(oss.str(), false);
  }

  void println() { emitSerial("", true); }
  void println(const String& s) { emitSerial(s.c_str(), true); }
  void println(const char* s) { emitSerial(s ? s : "", true); }
  void println(char c) { char b[2] = {c, 0}; emitSerial(b, true); }
  void println(int v, int base = DEC) { emitInt(v, base, true); }
  void println(unsigned int v, int base = DEC) { emitUint(v, base, true); }
  void println(long v, int base = DEC) { emitInt(static_cast<long long>(v), base, true); }
  void println(unsigned long v, int base = DEC) { emitUint(static_cast<unsigned long long>(v), base, true); }
  void println(double v, int digits = 2) {
    std::ostringstream oss;
    oss << std::fixed << std::setprecision(digits) << v;
    emitSerial(oss.str(), true);
  }

private:
  void emitSerial(const std::string& text, bool nl) {
    std::ostringstream oss;
    oss << "{\"type\":\"serialPrint\",\"t\":" << SimHal::simTimeMs()
        << ",\"text\":\"" << SimHal::jsonEscape(text)
        << "\",\"nl\":" << (nl ? "true" : "false") << "}";
    SimHal::emitRaw(oss.str());
  }
  void emitInt(long long v, int base, bool nl) {
    if (base == HEX) emitUint(static_cast<unsigned long long>(v), HEX, nl);
    else if (base == BIN) emitUint(static_cast<unsigned long long>(v), BIN, nl);
    else emitSerial(std::to_string(v), nl);
  }
  void emitUint(unsigned long long v, int base, bool nl) {
    if (base == HEX) {
      std::ostringstream oss;
      oss << std::uppercase << std::hex << v;
      emitSerial(oss.str(), nl);
    } else if (base == BIN) {
      if (v == 0) { emitSerial("0", nl); return; }
      std::string bits;
      while (v > 0) { bits.push_back((v & 1) ? '1' : '0'); v >>= 1; }
      std::reverse(bits.begin(), bits.end());
      emitSerial(bits, nl);
    } else {
      emitSerial(std::to_string(v), nl);
    }
  }
};

inline SerialClass Serial;

inline void pinMode(int pin, int mode) {
  if (pin >= 0 && pin < 48 && mode == INPUT_PULLUP) {
    SimHal::config().digitalValues[pin] = 1;
  }
  const char* modeStr = mode == OUTPUT ? "OUTPUT" : (mode == INPUT_PULLUP ? "INPUT_PULLUP" : "INPUT");
  std::ostringstream oss;
  oss << "{\"type\":\"pinMode\",\"t\":" << SimHal::simTimeMs()
      << ",\"gpio\":" << pin << ",\"mode\":\"" << modeStr << "\"}";
  SimHal::emitRaw(oss.str());
}

inline void digitalWrite(int pin, int val) {
  int d = val ? 1 : 0;
  if (pin >= 0 && pin < 48) SimHal::config().digitalValues[pin] = d;
  std::ostringstream oss;
  oss << "{\"type\":\"digitalWrite\",\"t\":" << SimHal::simTimeMs()
      << ",\"gpio\":" << pin << ",\"val\":" << d << "}";
  SimHal::emitRaw(oss.str());
}

inline int digitalRead(int pin) {
  if (pin >= 0 && pin < 48) return SimHal::config().digitalValues[pin] ? HIGH : LOW;
  return LOW;
}

inline int analogRead(int pin) {
  if (pin >= 0 && pin < 48) return SimHal::config().analogValues[pin];
  return 0;
}

inline void analogWrite(int pin, int val) {
  int v = std::max(0, std::min(255, val));
  std::ostringstream oss;
  oss << "{\"type\":\"analogWrite\",\"t\":" << SimHal::simTimeMs()
      << ",\"gpio\":" << pin << ",\"val\":" << v << "}";
  SimHal::emitRaw(oss.str());
}

inline int& ledcChannelPin(int ch) {
  static int map[16] = {0};
  return map[(ch >= 0 && ch < 16) ? ch : 0];
}
inline void ledcSetup(int /*ch*/, double /*freq*/, int /*res*/) {}
inline void ledcAttachPin(int pin, int ch) { ledcChannelPin(ch) = pin; }
inline void ledcWrite(int ch, int duty) { analogWrite(ledcChannelPin(ch), duty); }

inline void tone(int pin, int freq, long /*dur*/ = 0) {
  std::ostringstream oss;
  oss << "{\"type\":\"tone\",\"t\":" << SimHal::simTimeMs()
      << ",\"gpio\":" << pin << ",\"freq\":" << std::max(0, freq) << "}";
  SimHal::emitRaw(oss.str());
}

inline void noTone(int pin) {
  std::ostringstream oss;
  oss << "{\"type\":\"noTone\",\"t\":" << SimHal::simTimeMs()
      << ",\"gpio\":" << pin << "}";
  SimHal::emitRaw(oss.str());
}

inline void delay(unsigned long ms) {
  SimHal::simTimeMs() += ms;
}

inline void delayMicroseconds(unsigned int us) {
  SimHal::simTimeMs() += (us + 999) / 1000;
}

inline unsigned long millis() {
  return static_cast<unsigned long>(SimHal::simTimeMs());
}

inline unsigned long micros() {
  return static_cast<unsigned long>(SimHal::simTimeMs() * 1000UL);
}

inline long map(long x, long in_min, long in_max, long out_min, long out_max) {
  if (in_max == in_min) return out_min;
  return (x - in_min) * (out_max - out_min) / (in_max - in_min) + out_min;
}

template <typename T>
inline T constrain(T amt, T low, T high) {
  return (amt < low) ? low : ((amt > high) ? high : amt);
}

template <typename A, typename B>
inline auto min(A a, B b) -> decltype(a < b ? a : b) { return a < b ? a : b; }

template <typename A, typename B>
inline auto max(A a, B b) -> decltype(a > b ? a : b) { return a > b ? a : b; }
