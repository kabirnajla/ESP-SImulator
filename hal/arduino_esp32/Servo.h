#pragma once
#include "Arduino.h"

class Servo {
private:
  int pin_ = -1;
  int angle_ = 90;

public:
  int attach(int pin) {
    pin_ = pin;
    std::ostringstream oss;
    oss << "{\"type\":\"servoAttach\",\"t\":" << SimHal::simTimeMs()
        << ",\"gpio\":" << pin_ << "}";
    SimHal::emitRaw(oss.str());
    return pin_;
  }

  void write(int angle) {
    if (pin_ < 0) return;
    angle_ = std::max(0, std::min(180, angle));
    std::ostringstream oss;
    oss << "{\"type\":\"servoWrite\",\"t\":" << SimHal::simTimeMs()
        << ",\"gpio\":" << pin_ << ",\"angle\":" << angle_ << "}";
    SimHal::emitRaw(oss.str());
  }

  int read() const { return angle_; }
  void detach() { pin_ = -1; }
};
