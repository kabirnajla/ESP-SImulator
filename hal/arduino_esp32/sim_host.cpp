#include "Arduino.h"
#include <iostream>

extern void setup();
extern void loop();

namespace {
  double extractNumber(const std::string& json, const char* key, double fallback) {
    std::string pattern = std::string("\"") + key + "\":";
    auto pos = json.find(pattern);
    if (pos == std::string::npos) return fallback;
    pos += pattern.size();
    return std::atof(json.c_str() + pos);
  }

  void extractIntArray(const std::string& json, const char* key, std::vector<int>& out) {
    out.clear();
    std::string pattern = std::string("\"") + key + "\":[";
    auto pos = json.find(pattern);
    if (pos == std::string::npos) return;
    pos += pattern.size();
    auto end = json.find(']', pos);
    if (end == std::string::npos) return;
    std::string slice = json.substr(pos, end - pos);
    size_t i = 0;
    while (i < slice.size()) {
      while (i < slice.size() && (slice[i] == ' ' || slice[i] == ',')) i++;
      if (i >= slice.size()) break;
      out.push_back(std::atoi(slice.c_str() + i));
      while (i < slice.size() && slice[i] != ',') i++;
    }
  }

  void parseHostStdinConfig() {
    std::string input;
    std::string line;
    while (std::getline(std::cin, line)) {
      input += line;
      if (input.size() > 65536) break;
    }
    if (input.empty()) return;

    auto& cfg = SimHal::config();
    cfg.temperatureC = extractNumber(input, "temperatureC", cfg.temperatureC);
    cfg.humidityPct = extractNumber(input, "humidityPct", cfg.humidityPct);
    cfg.distanceCm = extractNumber(input, "distanceCm", cfg.distanceCm);
    cfg.lightLux = extractNumber(input, "lightLux", cfg.lightLux);

    extractIntArray(input, "i2cAckAddrs", cfg.i2cAckAddrs);

    std::vector<int> vals;
    extractIntArray(input, "analogValues", vals);
    for (size_t i = 0; i < vals.size() && i < 48; i++) {
      cfg.analogValues[i] = vals[i];
    }
    extractIntArray(input, "digitalValues", vals);
    for (size_t i = 0; i < vals.size() && i < 48; i++) {
      cfg.digitalValues[i] = vals[i];
    }
  }
}

int main() {
  parseHostStdinConfig();

  setup();

  const int maxLoops = 4;
  for (int i = 0; i < maxLoops && SimHal::canEmit(); i++) {
    std::ostringstream b;
    b << "{\"type\":\"loopBoundary\",\"t\":" << SimHal::simTimeMs() << "}";
    SimHal::emitRaw(b.str());

    uint64_t tBefore = SimHal::simTimeMs();
    loop();
    if (SimHal::simTimeMs() == tBefore) {
      SimHal::simTimeMs() += 50; // Prevent zero-delay tight loop saturation
    }
  }

  std::cout << "{\"events\":[";
  const auto& evs = SimHal::eventLog();
  for (size_t i = 0; i < evs.size(); i++) {
    if (i > 0) std::cout << ",";
    std::cout << evs[i];
  }
  std::cout << "]}\n";
  return 0;
}
