# Microcontroller Firmware Guide

All firmware runs **100% locally** and communicates directly with the ThermoCare Node.js backend on your PC without any external cloud service.

## 1. ESP32 / ESP8266 (Wi-Fi WebSockets)
- Sketches:
  - `firmware/esp32_thermal_node/esp32_thermal_node.ino`
  - `firmware/esp8266_thermal_node/esp8266_thermal_node.ino`
- **Setup:**
  1. Install libraries via Arduino Library Manager: `WebSockets` (Markus Sattler), `ArduinoJson`, `OneWire`, `DallasTemperature` (and `DHT sensor library` if switching `#define USE_DHT22 1`).
  2. Update `WIFI_SSID`, `WIFI_PASSWORD`, and `SERVER_HOST` (your PC's local LAN IP, e.g., `192.168.1.100`).
  3. Flash at 115200 baud.

### ESP32 Wiring (Default)
| Signal | ESP32 Pin | Notes |
|---|---|---|
| DS18B20 DATA | `GPIO 4` | Use 4.7 kOhm pull-up resistor to `3.3V` |
| L298N `ENA` (PWM) | `GPIO 25` | 5 kHz 8-bit LEDC PWM |
| L298N `IN1` (Cooling) | `GPIO 26` | HIGH when `dir == "COOLING"` |
| L298N `IN2` (Heating) | `GPIO 27` | HIGH when `dir == "HEATING"` |

---

## 2. STM32 Blue Pill (`STM32F103C8T6` via USB Serial)
- Sketch & PlatformIO config:
  - `firmware/stm32_bluepill_thermal/stm32_bluepill_thermal.ino`
  - `firmware/stm32_bluepill_thermal/platformio.ini`
- **Setup:**
  1. Flash via ST-Link / USB-TTL or PlatformIO (`pio run -t upload`). Note: For PlatformIO, rename or symlink `.ino` to `src/main.cpp` or add `src_dir = .` if building outside Arduino IDE.
  2. Plug the Blue Pill into USB (or USB-UART adapter), open `http://localhost:3000`, click **Refresh Ports** in the **Hardware & Simulator** panel, select the `COMx` / `/dev/ttyACMx` port, and click **Connect**.

### STM32 Blue Pill Wiring (Default)
| Signal | STM32 Pin | Notes |
|---|---|---|
| DS18B20 DATA | `PB12` | Use 4.7 kOhm pull-up resistor to `3.3V` |
| L298N `ENA` (PWM) | `PA8` | Hardware Timer PWM (`TIM1_CH1`) |
| L298N `IN1` (Cooling) | `PB0` | HIGH when `dir == "COOLING"` |
| L298N `IN2` (Heating) | `PB1` | HIGH when `dir == "HEATING"` |

### Serial JSON Protocol (115200 baud, newline-terminated)
**STM32 -> PC:**
```json
{"temp": 37.1, "pwm": 40, "mode": "AUTO", "dir": "COOLING", "board": "STM32 Blue Pill"}
```

**PC -> STM32:**
```json
{"cmd": "ACTUATE", "mode": "AUTO", "pwm": 65, "dir": "COOLING", "target": 37.0, "estop": false}
```
