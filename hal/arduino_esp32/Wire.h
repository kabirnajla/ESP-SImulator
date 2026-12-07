#pragma once
#include "Arduino.h"
#include <vector>

class TwoWire {
private:
  int sda_ = 21;
  int scl_ = 22;
  uint8_t txAddr_ = 0;
  std::vector<uint8_t> txBuf_;
  std::vector<uint8_t> rxBuf_;
  size_t rxIdx_ = 0;

public:
  bool begin(int sda = 21, int scl = 22) {
    sda_ = sda;
    scl_ = scl;
    std::ostringstream oss;
    oss << "{\"type\":\"wireBegin\",\"t\":" << SimHal::simTimeMs()
        << ",\"sda\":" << sda_ << ",\"scl\":" << scl_ << "}";
    SimHal::emitRaw(oss.str());
    return true;
  }

  void beginTransmission(uint8_t addr) {
    txAddr_ = addr;
    txBuf_.clear();
  }

  size_t write(uint8_t v) {
    txBuf_.push_back(v);
    return 1;
  }

  size_t write(const uint8_t* data, size_t len) {
    for (size_t i = 0; i < len; i++) txBuf_.push_back(data[i]);
    return len;
  }

  uint8_t endTransmission(bool /*sendStop*/ = true) {
    if (sda_ != 21 || scl_ != 22) return 2; // Wrong SDA/SCL bus lines -> NACK
    const auto& acks = SimHal::config().i2cAckAddrs;
    if (std::find(acks.begin(), acks.end(), static_cast<int>(txAddr_)) != acks.end()) {
      return 0; // ACK
    }
    return 2; // Address NACK
  }

  uint8_t requestFrom(uint8_t addr, uint8_t quantity) {
    rxBuf_.clear();
    rxIdx_ = 0;
    const auto& acks = SimHal::config().i2cAckAddrs;
    if (sda_ == 21 && scl_ == 22 &&
        std::find(acks.begin(), acks.end(), static_cast<int>(addr)) != acks.end()) {
      for (uint8_t i = 0; i < quantity; i++) rxBuf_.push_back(0);
    }
    return static_cast<uint8_t>(rxBuf_.size());
  }

  int available() {
    return rxIdx_ < rxBuf_.size() ? static_cast<int>(rxBuf_.size() - rxIdx_) : 0;
  }

  int read() {
    if (rxIdx_ < rxBuf_.size()) return rxBuf_[rxIdx_++];
    return -1;
  }
};

inline TwoWire Wire;
