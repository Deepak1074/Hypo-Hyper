/*
 * ThermoCare ICU - ESP8266 (NodeMCU / Wemos D1 Mini) Thermal Monitoring Node
 *
 * Connects over local Wi-Fi WebSockets to Node.js backend on port 3000.
 * Reads DS18B20 (or DHT22) and drives DC motor via L298N / MOSFET PWM.
 */

#include <ESP8266WiFi.h>
#include <WebSocketsClient.h>
#include <ArduinoJson.h>
#include <OneWire.h>
#include <DallasTemperature.h>

// ================= USER CONFIGURATION =================
const char* WIFI_SSID     = "YOUR_LOCAL_WIFI_SSID";
const char* WIFI_PASSWORD = "YOUR_LOCAL_WIFI_PASSWORD";

const char* SERVER_HOST   = "192.168.1.100";
const uint16_t SERVER_PORT = 3000;
const char* WS_PATH       = "/ws?role=hardware&board=ESP8266";

#define SENSOR_PIN    D4   // GPIO2
#define MOTOR_PWM_PIN D1   // GPIO5 (L298N ENA)
#define MOTOR_IN1_PIN D2   // GPIO4
#define MOTOR_IN2_PIN D3   // GPIO0
// ======================================================

OneWire oneWire(SENSOR_PIN);
DallasTemperature ds18b20(&oneWire);
WebSocketsClient webSocket;

unsigned long lastTelemetryMs = 0;
int currentPwm = 0;
String currentMode = "AUTO";
String currentDir = "IDLE";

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

void webSocketEvent(WStype_t type, uint8_t* payload, size_t length) {
  if (type == WStype_CONNECTED) {
    Serial.println("[WS] Connected to ThermoCare server");
    webSocket.sendTXT("{\"type\":\"hardware_hello\",\"board\":\"ESP8266\"}");
  } else if (type == WStype_TEXT) {
    StaticJsonDocument<256> doc;
    if (deserializeJson(doc, payload, length) == DeserializationError::Ok) {
      const char* cmd = doc["cmd"] | "ACTUATE";
      currentMode = String(doc["mode"] | "AUTO");
      bool estop = (strcmp(cmd, "ESTOP") == 0) || (doc["estop"] | false);
      applyMotorOutput(doc["pwm"] | 0, String(doc["dir"] | "IDLE"), estop);
    }
  }
}

void setup() {
  Serial.begin(115200);
  analogWriteRange(255);
  analogWriteFreq(5000);

  pinMode(MOTOR_PWM_PIN, OUTPUT);
  pinMode(MOTOR_IN1_PIN, OUTPUT);
  pinMode(MOTOR_IN2_PIN, OUTPUT);
  applyMotorOutput(0, "IDLE", false);

  ds18b20.begin();

  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  while (WiFi.status() != WL_CONNECTED) {
    delay(400);
    Serial.print(".");
  }
  Serial.printf("\n[WiFi] IP: %s\n", WiFi.localIP().toString().c_str());

  webSocket.begin(SERVER_HOST, SERVER_PORT, WS_PATH);
  webSocket.onEvent(webSocketEvent);
  webSocket.setReconnectInterval(3000);
}

void loop() {
  webSocket.loop();

  unsigned long now = millis();
  if (now - lastTelemetryMs >= 1000) {
    lastTelemetryMs = now;
    ds18b20.requestTemperatures();
    float tempC = ds18b20.getTempCByIndex(0);
    if (isnan(tempC) || tempC < -50.0 || tempC > 100.0) return;

    StaticJsonDocument<256> outDoc;
    outDoc["temp"] = roundf(tempC * 100.0f) / 100.0f;
    outDoc["pwm"] = currentPwm;
    outDoc["mode"] = currentMode;
    outDoc["dir"] = currentDir;
    outDoc["board"] = "ESP8266";

    String jsonStr;
    serializeJson(outDoc, jsonStr);
    webSocket.sendTXT(jsonStr);
  }
}
