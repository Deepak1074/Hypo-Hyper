# ThermoCare ICU — Local IoT Patient Thermal Monitoring & Actuation Web Application

A complete, **100% locally hosted** IoT clinical dashboard and closed-loop actuator controller designed to monitor **Hypothermia** and **Hyperthermia** patients by maintaining chamber/room temperature at **37.0 °C** (default safe range **36.5 °C – 37.5 °C**).

---

## Features

- **100% Offline / Localhost Execution:** Runs entirely on `http://localhost:3000` with zero external cloud services or external CDNs.
- **Real-Time Telemetry & High-DPI Charting:** Live chamber temperature (`°C`), optional core/body temperature (`°C`) & relative humidity (`%`), hardware connection badge (Board Type, IP/COM Port, Last Packet timestamp), and interactive 10–30 minute time-series trend chart.
- **Clinical Threshold & Alarm System (Target 37.0 °C):**
  - Editable lower/upper thresholds (`36.5 °C` – `37.5 °C` default).
  - **Hypothermia Alert (`< 36.5 °C`):** Flashing blue/amber banner, pop-up modal, and synthesized medical audio tone.
  - **Hyperthermia Alert (`> 37.5 °C`):** Flashing red critical banner, pop-up modal, and urgent medical audio tone.
  - **Acknowledge / Mute Alarm** button + persistent **Alert History Log** table with CSV export.
- **Dual-Mode DC Motor Actuator Control:**
  - **AUTO (PID):** Closed-loop PID controller automatically computes DC motor PWM (`0–100%`) and airflow direction (`COOLING` / `HEATING` / `IDLE`) around `37.0 °C`.
  - **MANUAL OVERRIDE:** Instant switch to manual PWM slider (`0–100%`), direction toggle, quick presets (`Off`, `25%`, `50%`, `75%`, `100%`), and **Emergency Stop (E-STOP)**.
- **Hardware Support + Built-In Simulator:**
  - **ESP32 / ESP8266** over local Wi-Fi WebSockets (`/ws?role=hardware`) or HTTP (`POST /api/telemetry/ingest`).
  - **STM32 Blue Pill (`STM32F103C8T6`)** over USB Serial UART (`115200` baud JSON packets).
  - **Built-in Hardware Simulator:** Toggleable Demo Mode with realistic chamber thermal physics and one-click **Hypothermia Drift (`< 36.5 °C`)** and **Hyperthermia Spike (`> 37.5 °C`)** test scenarios.
- **Local SQLite Logging:** Uses `sql.js` (pure WebAssembly SQLite stored in `data/telemetry.db`) to persist telemetry history, alert events, and threshold settings with CSV export.

---

## Folder Structure

```text
patient-thermal-monitor/
├── package.json
├── server.js                              # Express + WebSocket server + Alert & Control Engine
├── src/
│   ├── db.js                              # SQLite (sql.js) persistence & CSV export
│   ├── pidController.js                   # Closed-loop PID thermal controller
│   ├── simulator.js                       # Built-in hardware thermal chamber simulator
│   └── serialBridge.js                    # USB Serial UART bridge (STM32 Blue Pill)
├── public/
│   ├── index.html                         # Medical-grade dashboard UI
│   ├── styles.css                         # Dark & Light clinical themes
│   ├── chart.js                           # Custom Canvas time-series chart
│   └── app.js                             # WebSocket client, Web Audio alarms, UI logic
├── firmware/
│   ├── README.md                          # Pinouts & flashing instructions
│   ├── esp32_thermal_node/
│   │   └── esp32_thermal_node.ino         # ESP32 Wi-Fi WebSocket + L298N PWM sketch
│   ├── esp8266_thermal_node/
│   │   └── esp8266_thermal_node.ino       # ESP8266 Wi-Fi WebSocket + L298N PWM sketch
│   └── stm32_bluepill_thermal/
│       ├── stm32_bluepill_thermal.ino     # STM32F103C8T6 USB Serial JSON sketch
│       └── platformio.ini                 # PlatformIO configuration
└── data/                                  # Created automatically (telemetry.db)
```

---

## Quick Start (Localhost)

### Prerequisites
- **Node.js v18+ LTS** (includes `npm`)
  - If Node.js is not yet installed on Windows:
    ```powershell
    winget install --id OpenJS.NodeJS.LTS -e
    ```
    Then open a new terminal so `node` and `npm` are in your `PATH`.

### Launch Commands
```powershell
cd C:\Users\mdeep\.gemini\antigravity\scratch\patient-thermal-monitor
npm.cmd install
npm.cmd start
```
*(Or run `node server.js` directly if PowerShell execution policy restricts `npm.ps1`.)*

Open your browser to:
```text
http://localhost:3000
```

> The built-in **Hardware Simulator** starts enabled by default so you can immediately verify live charting, closed-loop PID PWM actuation, Hypothermia/Hyperthermia alerts, audible tones, Manual Override, and E-Stop before connecting physical boards.

---

## Hardware & Protocol Reference

### WebSocket Endpoint (`ws://localhost:3000/ws`)
- **ESP32/ESP8266 connection URL:** `ws://<YOUR_PC_LAN_IP>:3000/ws?role=hardware&board=ESP32`
- **Telemetry JSON (Board -> Server):**
  ```json
  { "temp": 37.1, "humidity": 48.5, "pwm": 40, "mode": "AUTO", "dir": "COOLING", "board": "ESP32" }
  ```
- **Actuation Command JSON (Server -> Board):**
  ```json
  { "cmd": "ACTUATE", "mode": "AUTO", "pwm": 40, "dir": "COOLING", "target": 37.0, "estop": false }
  ```

### HTTP Fallback (`POST /api/telemetry/ingest`)
Boards using HTTP polling instead of WebSockets can `POST` the same telemetry JSON to `http://<YOUR_PC_LAN_IP>:3000/api/telemetry/ingest` and read the actuation command directly from the JSON response.

### STM32 Blue Pill Serial (`115200` baud)
Connect via USB, click **Refresh Ports** in the **Hardware & Simulator** card on the dashboard, select the COM port, and click **Connect**. See [firmware/README.md](firmware/README.md) for full pinouts.
