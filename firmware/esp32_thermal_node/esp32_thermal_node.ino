/*
 * ThermoCare ICU - ESP32 Thermal Monitoring & DC Motor Actuation Node
 *
 * Connects to local Node.js backend over Wi-Fi WebSockets (no cloud required).
 * Reads temperature from DS18B20 (or DHT22) and drives DC motor via L298N / MOSFET PWM.
 *
 * Required Libraries (Arduino Library Manager):
 *   - WebSockets by Markus Sattler (WebSocketsClient)
 *   - ArduinoJson by Benoit Blanchon (v6 or v7)
 *   - OneWire & DallasTemperature (for DS18B20)
 *   - DHT sensor library by Adafruit (optional, if USE_DHT22 == 1)
 */

#include <WiFi.h>
#include <WebSocketsClient.h>
#include <ArduinoJson.h>
#include <OneWire.h>
#include <DallasTemperature.h>

// ================= USER CONFIGURATION =================
const char* WIFI_SSID     = "YOUR_LOCAL_WIFI_SSID";
const char* WIFI_PASSWORD = "YOUR_LOCAL_WIFI_PASSWORD";

// Local PC IP running `node server.js` (find via `ipconfig` on Windows)
const char* SERVER_HOST   = "192.168.1.100";
const uint16_t SERVER_PORT = 3000;
const char* WS_PATH       = "/ws?role=hardware&board=ESP32";

// Set to 1 to use DHT22 instead of DS18B20
#define USE_DHT22 0
#define SENSOR_PIN 4

// L298N / MOSFET Motor Driver Pins
#define MOTOR_PWM_PIN 25   // Connect to L298N ENA (or MOSFET Gate)
#define MOTOR_IN1_PIN 26   // Cooling direction
#define MOTOR_IN2_PIN 27   // Heating airflow / reverse direction

#define PWM_FREQ      5000
#define PWM_RES_BITS  8
#define PWM_CHANNEL   0
// ======================================================

#if USE_DHT22
  #include <DHT.h>
  DHT dht(SENSOR_PIN, DHT22);
#else
  OneWire oneWire(SENSOR_PIN);
  DallasTemperature ds18b20(&oneWire);
#endif

WebSocketsClient webSocket;

unsigned long lastTelemetryMs = 0;
const unsigned long TELEMETRY_INTERVAL_MS = 1000;

int currentPwm = 0;        // 0..100 %
String currentMode = "AUTO";
String currentDir = "IDLE";
bool estopActive = false;

void applyMotorOutput(int pwmPct, const String& dir, bool estop) {
  if (estop || pwmPct <= 0 || dir == "IDLE") {
    digitalWrite(MOTOR_IN1_PIN, LOW);
    digitalWrite(MOTOR_IN2_PIN, LOW);
    #if defined(ESP_ARDUINO_VERSION_MAJOR) && ESP_ARDUINO_VERSION_MAJOR >= 3
      ledcWrite(MOTOR_PWM_PIN, 0);
    #else
      ledcWrite(PWM_CHANNEL, 0);
    #endif
    currentPwm = 0;
    currentDir = "IDLE";
    return;
  }

  int clamped = constrain(pwmPct, 0, 100);
  uint32_t duty = map(clamped, 0, 100, 0, 255);

  if (dir == "COOLING") {
    digitalWrite(MOTOR_IN1_PIN, HIGH);
    digitalWrite(MOTOR_IN2_PIN, LOW);
  } else {
    // HEATING airflow / secondary thermal actuator
    digitalWrite(MOTOR_IN1_PIN, LOW);
    digitalWrite(MOTOR_IN2_PIN, HIGH);
  }

  #if defined(ESP_ARDUINO_VERSION_MAJOR) && ESP_ARDUINO_VERSION_MAJOR >= 3
    ledcWrite(MOTOR_PWM_PIN, duty);
  #else
    ledcWrite(PWM_CHANNEL, duty);
  #endif

  currentPwm = clamped;
  currentDir = dir;
}

void handleServerMessage(uint8_t* payload, size_t length) {
  StaticJsonDocument<256> doc;
  DeserializationError err = deserializeJson(doc, payload, length);
  if (err) {
    Serial.print("[WS] JSON parse error: ");
    Serial.println(err.c_str());
    return;
  }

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

  Serial.printf("[CMD] mode=%s dir=%s pwm=%d%% estop=%s\n",
                currentMode.c_str(), currentDir.c_str(), currentPwm, estopActive ? "YES" : "NO");
}

void webSocketEvent(WStype_t type, uint8_t* payload, size_t length) {
  switch (type) {
    case WStype_DISCONNECTED:
      Serial.println("[WS] Disconnected from localhost server");
      break;
    case WStype_CONNECTED:
      Serial.println("[WS] Connected to ThermoCare server");
      webSocket.sendTXT("{\"type\":\"hardware_hello\",\"board\":\"ESP32\"}");
      break;
    case WStype_TEXT:
      handleServerMessage(payload, length);
      break;
    default:
      break;
  }
}

void setup() {
  Serial.begin(115200);
  pinMode(MOTOR_IN1_PIN, OUTPUT);
  pinMode(MOTOR_IN2_PIN, OUTPUT);

  #if defined(ESP_ARDUINO_VERSION_MAJOR) && ESP_ARDUINO_VERSION_MAJOR >= 3
    ledcAttach(MOTOR_PWM_PIN, PWM_FREQ, PWM_RES_BITS);
  #else
    ledcSetup(PWM_CHANNEL, PWM_FREQ, PWM_RES_BITS);
    ledcAttachPin(MOTOR_PWM_PIN, PWM_CHANNEL);
  #endif
  applyMotorOutput(0, "IDLE", false);

  #if USE_DHT22
    dht.begin();
  #else
    ds18b20.begin();
  #endif

  Serial.printf("Connecting to WiFi: %s\n", WIFI_SSID);
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  while (WiFi.status() != WL_CONNECTED) {
    delay(400);
    Serial.print(".");
  }
  Serial.printf("\n[WiFi] Connected! IP: %s\n", WiFi.localIP().toString().c_str());

  webSocket.begin(SERVER_HOST, SERVER_PORT, WS_PATH);
  webSocket.onEvent(webSocketEvent);
  webSocket.setReconnectInterval(3000);
}

void loop() {
  webSocket.loop();

  unsigned long now = millis();
  if (now - lastTelemetryMs >= TELEMETRY_INTERVAL_MS) {
    lastTelemetryMs = now;

    float tempC = NAN;
    float humidity = NAN;

    #if USE_DHT22
      tempC = dht.readTemperature();
      humidity = dht.readHumidity();
    #else
      ds18b20.requestTemperatures();
      tempC = ds18b20.getTempCByIndex(0);
    #endif

    if (isnan(tempC) || tempC < -50.0 || tempC > 100.0) {
      Serial.println("[Sensor] Invalid temperature reading; check DS18B20/DHT22 wiring.");
      return;
    }

    StaticJsonDocument<256> outDoc;
    outDoc["temp"] = roundf(tempC * 100.0f) / 100.0f;
    if (!isnan(humidity)) {
      outDoc["humidity"] = roundf(humidity * 10.0f) / 10.0f;
    }
    outDoc["pwm"] = currentPwm;
    outDoc["mode"] = currentMode;
    outDoc["dir"] = currentDir;
    outDoc["board"] = "ESP32";

    String jsonStr;
    serializeJson(outDoc, jsonStr);
    webSocket.sendTXT(jsonStr);
  }
}
