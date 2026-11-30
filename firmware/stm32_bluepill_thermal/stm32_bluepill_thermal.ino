/*
 * ThermoCare ICU - STM32 Blue Pill (STM32F103C8T6) USB Serial Node
 *
 * Communicates over USB Serial UART (115200 baud) using newline-delimited JSON:
 *   TX -> {"temp": 37.1, "pwm": 40, "mode": "AUTO", "dir": "COOLING", "board": "STM32 Blue Pill"}
 *   RX <- {"cmd": "ACTUATE", "mode": "AUTO", "pwm": 65, "dir": "COOLING", "target": 37.0, "estop": false}
 *
 * Compatible with Arduino STM32duino core & PlatformIO.
 */

#include <Arduino.h>
#include <ArduinoJson.h>
#include <OneWire.h>
#include <DallasTemperature.h>

// ================= PIN CONFIGURATION (STM32F103C8T6) =================
#define DS18B20_PIN     PB12   // 4.7k pull-up resistor to 3.3V required
#define MOTOR_PWM_PIN   PA8    // Hardware PWM (TIM1_CH1) -> L298N ENA / MOSFET
#define MOTOR_IN1_PIN   PB0    // L298N IN1 (Cooling)
#define MOTOR_IN2_PIN   PB1    // L298N IN2 (Heating airflow)
#define STATUS_LED_PIN  PC13   // Onboard Blue Pill LED (active LOW)
// =====================================================================

OneWire oneWire(DS18B20_PIN);
DallasTemperature ds18b20(&oneWire);

String rxBuffer = "";
unsigned long lastTxMs = 0;

int currentPwm = 0;
String currentMode = "AUTO";
String currentDir = "IDLE";
bool estopActive = false;

void applyMotorOutput(int pwmPct, const String& dir, bool estop) {
  if (estop || pwmPct <= 0 || dir == "IDLE") {
    digitalWrite(MOTOR_IN1_PIN, LOW);
    digitalWrite(MOTOR_IN2_PIN, LOW);
    analogWrite(MOTOR_PWM_PIN, 0);
    currentPwm = 0;
    currentDir = "IDLE";
    return;
  }

  int clamped = constrain(pwmPct, 0, 100);
  int duty = map(clamped, 0, 100, 0, 255);

  if (dir == "COOLING") {
    digitalWrite(MOTOR_IN1_PIN, HIGH);
    digitalWrite(MOTOR_IN2_PIN, LOW);
  } else {
    digitalWrite(MOTOR_IN1_PIN, LOW);
    digitalWrite(MOTOR_IN2_PIN, HIGH);
  }

  analogWrite(MOTOR_PWM_PIN, duty);
  currentPwm = clamped;
  currentDir = dir;
}

void processIncomingLine(const String& line) {
  if (!line.startsWith("{")) return;

  StaticJsonDocument<256> doc;
  DeserializationError err = deserializeJson(doc, line);
  if (err) return;

  const char* cmd  = doc["cmd"] | "ACTUATE";
  const char* mode = doc["mode"] | "AUTO";
  const char* dir  = doc["dir"]  | "IDLE";
  int pwm          = doc["pwm"]  | 0;
  bool estop       = doc["estop"] | false;

  if (strcmp(cmd, "ESTOP") == 0) {
    estop = true;
  }

  currentMode = String(mode);
  estopActive = estop;
  applyMotorOutput(pwm, String(dir), estopActive);
}

void setup() {
  Serial.begin(115200);
  pinMode(STATUS_LED_PIN, OUTPUT);
  digitalWrite(STATUS_LED_PIN, HIGH); // LED off

  pinMode(MOTOR_PWM_PIN, OUTPUT);
  pinMode(MOTOR_IN1_PIN, OUTPUT);
  pinMode(MOTOR_IN2_PIN, OUTPUT);
  applyMotorOutput(0, "IDLE", false);

  ds18b20.begin();
}

void loop() {
  // Non-blocking Serial RX line reader
  while (Serial.available() > 0) {
    char c = (char)Serial.read();
    if (c == '\n') {
      rxBuffer.trim();
      if (rxBuffer.length() > 0) {
        processIncomingLine(rxBuffer);
      }
      rxBuffer = "";
    } else if (rxBuffer.length() < 300) {
      rxBuffer += c;
    }
  }

  unsigned long now = millis();
  if (now - lastTxMs >= 1000) {
    lastTxMs = now;
    digitalWrite(STATUS_LED_PIN, !digitalRead(STATUS_LED_PIN));

    ds18b20.requestTemperatures();
    float tempC = ds18b20.getTempCByIndex(0);

    // If no DS18B20 sensor is attached on the bench, skip or handle safely
    if (tempC == DEVICE_DISCONNECTED_C || tempC < -50.0 || tempC > 100.0) {
      return;
    }

    StaticJsonDocument<256> outDoc;
    outDoc["temp"] = roundf(tempC * 100.0f) / 100.0f;
    outDoc["pwm"] = currentPwm;
    outDoc["mode"] = currentMode;
    outDoc["dir"] = currentDir;
    outDoc["board"] = "STM32 Blue Pill";

    serializeJson(outDoc, Serial);
    Serial.println();
  }
}
