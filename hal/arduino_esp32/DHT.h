#pragma once
#include "Arduino.h"

#define DHT11 11
#define DHT22 22

class DHT {
private:
  int pin_;
  int type_;
public:
  DHT(int pin = 4, int type = DHT22) : pin_(pin), type_(type) {}
  void begin() {}
  float readTemperature(bool f = false) {
    float c = static_cast<float>(SimHal::config().temperatureC);
    return f ? (c * 1.8f + 32.0f) : c;
  }
  float readHumidity() {
    return static_cast<float>(SimHal::config().humidityPct);
  }
};
