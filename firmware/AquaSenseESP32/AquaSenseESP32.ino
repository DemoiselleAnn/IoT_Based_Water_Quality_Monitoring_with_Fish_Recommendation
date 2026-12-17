#include <WiFi.h>
#include <HTTPClient.h>
#include <OneWire.h>
#include <DallasTemperature.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>

// Wi-Fi and dashboard API. Use your computer's LAN IP, not localhost.
const char* WIFI_SSID = "YOUR_WIFI_NAME";
const char* WIFI_PASSWORD = "YOUR_WIFI_PASSWORD";
const char* API_URL = "http://192.168.1.100:3000/api/readings";
const char* DEVICE_ID = "aquasense-esp32";

// Sensor pins
#define DS18B20_PIN 4
#define TURBIDITY_PIN 34

// LED pins
#define GREEN_LED 16
#define YELLOW_LED 17
#define RED_LED 18
#define BLUE_LED 19

// Separate turbidity indicator LEDs
#define TURBIDITY_GREEN_LED 25
#define TURBIDITY_YELLOW_LED 26
#define TURBIDITY_RED_LED 27

// Active buzzer
#define BUZZER_PIN 23

OneWire oneWire(DS18B20_PIN);
DallasTemperature sensors(&oneWire);

// Water limits. These are only the starting values: the ESP32 downloads the
// current limits from the dashboard's Admin Settings (see fetchDeviceConfig),
// so the LEDs and buzzer always match the dashboard colors.
float tempCold = 20.0;            // below this = COLD (blue)
float tempNormalMax = 30.0;       // up to this = NORMAL (green)
float tempHot = 35.0;             // from this = HOT (red); between = MODERATE (yellow)
float turbidityClearMax = 25.0;   // up to this NTU = Clear (green)
float turbidityModerateMax = 65.0; // up to this NTU = Moderate (yellow); above = High (red)

const unsigned long CONFIG_REFRESH_INTERVAL = 30000;
unsigned long lastConfigFetch = 0;
bool configFetchedOnce = false;

const unsigned long COLD_BEEP = 3000;
const unsigned long HOT_BEEP = 1000;

const unsigned long BEEP_DURATION = 200;
const unsigned long SENSOR_INTERVAL = 5000;

const int TURBIDITY_SAMPLES = 20;
const float ADC_REFERENCE_VOLTAGE = 3.3;
const int ADC_MAX = 4095;
const int TURBIDITY_DISCONNECTED_RAW = 4090;

// Calibrate these two values using clean water and very cloudy water.
const float CLEAR_WATER_VOLTAGE = 2.70;
const float CLOUDY_WATER_VOLTAGE = 0.80;

unsigned long lastSensorRead = 0;
unsigned long lastBeepStart = 0;
unsigned long beepInterval = 0;

bool buzzerOn = false;
bool temperatureValid = false;
bool firstReading = true;
int currentStatus = -1;
portMUX_TYPE buzzerMux = portMUX_INITIALIZER_UNLOCKED;
int requestedStatus = -1;
unsigned long requestedInterval = 0;

void setBuzzerPattern(int status, unsigned long interval) {
  portENTER_CRITICAL(&buzzerMux);
  requestedStatus = status;
  requestedInterval = interval;
  portEXIT_CRITICAL(&buzzerMux);
}

void allLEDsOff() {
  digitalWrite(GREEN_LED, LOW);
  digitalWrite(YELLOW_LED, LOW);
  digitalWrite(RED_LED, LOW);
  digitalWrite(BLUE_LED, LOW);
  digitalWrite(TURBIDITY_GREEN_LED, LOW);
  digitalWrite(TURBIDITY_YELLOW_LED, LOW);
  digitalWrite(TURBIDITY_RED_LED, LOW);
}

void stopBuzzer() {
  digitalWrite(BUZZER_PIN, LOW);
  buzzerOn = false;
}

void startBeep() {
  digitalWrite(BUZZER_PIN, HIGH);
  buzzerOn = true;
  lastBeepStart = millis();
}

void updateBuzzer() {
  portENTER_CRITICAL(&buzzerMux);
  int status = requestedStatus;
  unsigned long interval = requestedInterval;
  portEXIT_CRITICAL(&buzzerMux);

  // Zero interval means silent (green/yellow), including during an active beep.
  if (status < 0 || interval == 0) {
    stopBuzzer();
    currentStatus = status;
    return;
  }

  beepInterval = interval;
  if (status != currentStatus) {
    currentStatus = status;
    startBeep();
  }

  unsigned long now = millis();

  if (buzzerOn && now - lastBeepStart >= BEEP_DURATION) {
    stopBuzzer();
  }

  if (!buzzerOn && now - lastBeepStart >= beepInterval) {
    startBeep();
  }
}

// Only this task controls the buzzer after setup. Network calls can block
// the sensor loop for seconds without stretching or delaying the beeps.
void buzzerTask(void* parameter) {
  while (true) {
    updateBuzzer();
    vTaskDelay(pdMS_TO_TICKS(10));
  }
}

String updateTemperature(float temp) {
  String label;

  if (temp < tempCold) {
    label = "COLD";
  } else if (temp <= tempNormalMax) {
    label = "NORMAL";
  } else if (temp < tempHot) {
    label = "MODERATE";
  } else {
    label = "HOT";
  }

  Serial.print("Status: ");
  Serial.println(label);
  return label;
}

void updateStatusLEDs(const String& temperatureStatus, const String& turbidityCondition) {
  allLEDsOff();

  // Temperature LEDs are controlled only by the water temperature.
  if (temperatureStatus == "HOT") {
    digitalWrite(RED_LED, HIGH);
    Serial.println("Temperature LED: RED - hot water");
  } else if (temperatureStatus == "MODERATE") {
    digitalWrite(YELLOW_LED, HIGH);
    Serial.println("Temperature LED: YELLOW - moderate temperature");
  } else if (temperatureStatus == "COLD") {
    digitalWrite(BLUE_LED, HIGH);
    Serial.println("Temperature LED: BLUE - cold water");
  } else if (temperatureStatus == "NORMAL") {
    digitalWrite(GREEN_LED, HIGH);
    Serial.println("Temperature LED: GREEN - normal temperature");
  } else {
    setBuzzerPattern(1, 0);
    Serial.println("Temperature LEDs: OFF - temperature sensor unavailable");
  }

  // Turbidity LEDs are controlled only by the water clarity classification.
  if (turbidityCondition == "High") {
    digitalWrite(TURBIDITY_RED_LED, HIGH);
    Serial.println("Turbidity LED: RED - dirty water");
  } else if (turbidityCondition == "Moderate") {
    digitalWrite(TURBIDITY_YELLOW_LED, HIGH);
    Serial.println("Turbidity LED: YELLOW - cloudy/moderate water");
  } else if (turbidityCondition == "Clear") {
    digitalWrite(TURBIDITY_GREEN_LED, HIGH);
    Serial.println("Turbidity LED: GREEN - clean/clear water");
  }

  // The buzzer is reserved for cold, hot, or dirty/high-alert conditions.
  // Dirty water has priority over temperature so the alert is unmistakable.
  if (turbidityCondition == "High" || temperatureStatus == "HOT") {
    setBuzzerPattern(3, HOT_BEEP);
    Serial.println("Buzzer interval: 1 second (hot or dirty alert)");
  } else if (temperatureStatus == "COLD") {
    setBuzzerPattern(0, COLD_BEEP);
    Serial.println("Buzzer interval: 3 seconds (cold alert)");
  } else {
    setBuzzerPattern(1, 0);
    Serial.println("Buzzer: OFF (normal/moderate temperature or clean/cloudy water)");
  }
}

void connectWiFi() {
  if (WiFi.status() == WL_CONNECTED) return;

  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  Serial.print("Connecting to Wi-Fi");

  unsigned long startedAt = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - startedAt < 15000) {
    delay(500);
    Serial.print(".");
  }

  Serial.println();
  if (WiFi.status() == WL_CONNECTED) {
    Serial.print("Wi-Fi connected. ESP32 IP: ");
    Serial.println(WiFi.localIP());
  } else {
    Serial.println("Wi-Fi connection failed. Will retry.");
  }
}

int readTurbidityRaw() {
  long total = 0;
  for (int i = 0; i < TURBIDITY_SAMPLES; i++) {
    total += analogRead(TURBIDITY_PIN);
    delay(2);
  }
  return total / TURBIDITY_SAMPLES;
}

float rawToVoltage(int rawValue) {
  return rawValue * (ADC_REFERENCE_VOLTAGE / ADC_MAX);
}

float voltageToNtu(float voltage) {
  float clear = max(CLEAR_WATER_VOLTAGE, CLOUDY_WATER_VOLTAGE);
  float cloudy = min(CLEAR_WATER_VOLTAGE, CLOUDY_WATER_VOLTAGE);
  float normalized = (clear - voltage) / (clear - cloudy);
  normalized = constrain(normalized, 0.0, 1.0);
  return normalized * 100.0;
}

String classifyTurbidity(float ntu) {
  if (ntu <= turbidityClearMax) return "Clear";
  if (ntu <= turbidityModerateMax) return "Moderate";
  return "High";
}

bool turbiditySensorConnected(int rawValue) {
  // An unplugged analog input in this setup is pulled to the ADC rail.
  // Treat the rail value as missing instead of reporting false clear water.
  return rawValue < TURBIDITY_DISCONNECTED_RAW;
}

// Downloads the water limits saved in the dashboard's Admin Settings.
// The server answers GET /api/device-config with plain "key=value" lines.
// If the server can't be reached, the current limits are kept.
void fetchDeviceConfig() {
  lastConfigFetch = millis();
  if (WiFi.status() != WL_CONNECTED) return;

  String configUrl = String(API_URL);
  configUrl.replace("/api/readings", "/api/device-config");

  HTTPClient http;
  http.setConnectTimeout(3000);
  http.setTimeout(3000);
  http.begin(configUrl);
  int code = http.GET();
  if (code != 200) {
    Serial.print("Limits download failed (");
    Serial.print(code);
    Serial.println("). Keeping current limits.");
    http.end();
    return;
  }
  String body = http.getString();
  http.end();

  float nextCold = tempCold, nextNormalMax = tempNormalMax, nextHot = tempHot;
  float nextClearMax = turbidityClearMax, nextModerateMax = turbidityModerateMax;
  int start = 0;
  while (start < (int)body.length()) {
    int end = body.indexOf('\n', start);
    if (end < 0) end = body.length();
    String line = body.substring(start, end);
    line.trim();
    int eq = line.indexOf('=');
    if (eq > 0) {
      String key = line.substring(0, eq);
      float value = line.substring(eq + 1).toFloat();
      if (key == "tempMin") nextCold = value;
      else if (key == "tempMax") nextNormalMax = value;
      else if (key == "tempHot") nextHot = value;
      else if (key == "clearMax") nextClearMax = value;
      else if (key == "moderateMax") nextModerateMax = value;
    }
    start = end + 1;
  }

  // Ignore anything that isn't in a sensible order.
  if (!(nextCold <= nextNormalMax && nextNormalMax <= nextHot && nextClearMax >= 0 && nextClearMax < nextModerateMax)) {
    Serial.println("Downloaded limits are invalid. Keeping current limits.");
    return;
  }

  bool changed = !configFetchedOnce || nextCold != tempCold || nextNormalMax != tempNormalMax || nextHot != tempHot
    || nextClearMax != turbidityClearMax || nextModerateMax != turbidityModerateMax;
  tempCold = nextCold;
  tempNormalMax = nextNormalMax;
  tempHot = nextHot;
  turbidityClearMax = nextClearMax;
  turbidityModerateMax = nextModerateMax;
  configFetchedOnce = true;

  if (changed) {
    Serial.print("Limits from dashboard: COLD < ");
    Serial.print(tempCold, 1);
    Serial.print(" C, NORMAL <= ");
    Serial.print(tempNormalMax, 1);
    Serial.print(" C, HOT >= ");
    Serial.print(tempHot, 1);
    Serial.print(" C | Clear <= ");
    Serial.print(turbidityClearMax, 1);
    Serial.print(" NTU, Moderate <= ");
    Serial.print(turbidityModerateMax, 1);
    Serial.println(" NTU");
  }
}

void postReading(bool includeTemperature, float temperatureC, int turbidityRaw, float turbidityVoltage, float turbidityNTU, const String& temperatureStatus, const String& turbidityCondition) {
  if (WiFi.status() != WL_CONNECTED) {
    connectWiFi();
    if (WiFi.status() != WL_CONNECTED) return;
  }

  HTTPClient http;
  http.begin(API_URL);
  http.addHeader("Content-Type", "application/json");

  String payload = "{";
  payload += "\"deviceId\":\"" + String(DEVICE_ID) + "\",";
  if (includeTemperature) {
    payload += "\"temperatureC\":" + String(temperatureC, 2) + ",";
    payload += "\"temperatureStatus\":\"" + temperatureStatus + "\",";
  }
  payload += "\"turbidityRaw\":" + String(turbidityRaw) + ",";
  payload += "\"turbidityVoltage\":" + String(turbidityVoltage, 3) + ",";
  payload += "\"turbidityNTU\":" + String(turbidityNTU, 1) + ",";
  payload += "\"turbidityCondition\":\"" + turbidityCondition + "\"";
  payload += "}";

  int responseCode = http.POST(payload);
  Serial.print("Dashboard POST response: ");
  Serial.println(responseCode);
  http.end();
}

void setup() {
  Serial.begin(115200);

  sensors.begin();

  pinMode(GREEN_LED, OUTPUT);
  pinMode(YELLOW_LED, OUTPUT);
  pinMode(RED_LED, OUTPUT);
  pinMode(BLUE_LED, OUTPUT);
  pinMode(TURBIDITY_GREEN_LED, OUTPUT);
  pinMode(TURBIDITY_YELLOW_LED, OUTPUT);
  pinMode(TURBIDITY_RED_LED, OUTPUT);
  pinMode(BUZZER_PIN, OUTPUT);

  allLEDsOff();
  stopBuzzer();

  if (xTaskCreate(buzzerTask, "water-buzzer", 2048, nullptr, 2, nullptr) != pdPASS) {
    Serial.println("ERROR: Could not start buzzer task. Check ESP32 memory.");
  }

  analogReadResolution(12);
  analogSetPinAttenuation(TURBIDITY_PIN, ADC_11db);

  sensors.setResolution(11);
  sensors.setWaitForConversion(false);
  sensors.requestTemperatures();

  Serial.println("========================");
  Serial.println("FISH FARM WATER MONITOR");
  Serial.println("Buzzer control: COLD=3s HOT/DIRTY=1s NORMAL/MODERATE=OFF");
  Serial.println("========================");

  connectWiFi();
  fetchDeviceConfig();
}

void loop() {
  // Refresh the limits from Admin Settings every 30 seconds.
  if (millis() - lastConfigFetch >= CONFIG_REFRESH_INTERVAL) {
    fetchDeviceConfig();
  }

  unsigned long now = millis();

  if (firstReading || now - lastSensorRead >= SENSOR_INTERVAL) {
    if (firstReading) {
      firstReading = false;
      lastSensorRead = now;
      return;
    }

    lastSensorRead = now;

    float temp = sensors.getTempCByIndex(0);
    sensors.requestTemperatures();

    Serial.println();
    Serial.println("----- WATER MONITOR -----");

    String temperatureStatus = "ERROR";
    if (temp == DEVICE_DISCONNECTED_C || temp < -10 || temp > 85) {
      temperatureValid = false;
      allLEDsOff();
      setBuzzerPattern(-1, 0);
      Serial.println("ERROR: DS18B20 NOT DETECTED!");
    } else {
      temperatureValid = true;
      Serial.print("Temperature: ");
      Serial.print(temp, 2);
      Serial.println(" C");
      temperatureStatus = updateTemperature(temp);
    }

    int turbidityRaw = readTurbidityRaw();
    bool turbidityValid = turbiditySensorConnected(turbidityRaw);
    float turbidityVoltage = rawToVoltage(turbidityRaw);
    float turbidityNTU = turbidityValid ? voltageToNtu(turbidityVoltage) : 0.0;
    String turbidityCondition = turbidityValid ? classifyTurbidity(turbidityNTU) : "ERROR";

    Serial.print("Turbidity ADC: ");
    Serial.println(turbidityRaw);
    Serial.print("Turbidity voltage: ");
    Serial.println(turbidityVoltage, 3);
    if (turbidityValid) {
      Serial.print("Estimated turbidity: ");
      Serial.print(turbidityNTU, 1);
      Serial.println(" NTU");
      Serial.print("Water Clarity: ");
      Serial.println(turbidityCondition);
    } else {
      Serial.println("ERROR: TURBIDITY SENSOR NOT DETECTED!");
    }

    updateStatusLEDs(temperatureStatus, turbidityCondition);
    if (turbidityValid) {
      postReading(temperatureValid, temp, turbidityRaw, turbidityVoltage, turbidityNTU, temperatureStatus, turbidityCondition);
    } else {
      Serial.println("Dashboard POST skipped: waiting for turbidity sensor");
    }

    Serial.println("-------------------------");
  }
}
