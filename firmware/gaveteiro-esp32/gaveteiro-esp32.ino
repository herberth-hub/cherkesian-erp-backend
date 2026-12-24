/*
 * GAVETEIRO COM TRAVA — placa ESP32 de 8 relés + leitor de QR GM65
 * -----------------------------------------------------------------
 * Bipa o QR do romaneio (RTG-xxxx) → pergunta ao ERP → o ERP responde qual
 * gaveta abrir (ou por que recusou) → a placa solta a trava por alguns segundos.
 *
 * Nada de senha no código: na 1ª vez a placa abre a rede Wi-Fi "Gaveteiro-XXXX".
 * Entre nela pelo celular e digite a rede da fábrica, a senha e a CHAVE DO
 * ARMÁRIO (gerada no ERP › Estoque › Gaveteiro › 🔑). Fica gravado na placa.
 * Para reconfigurar: segure o botão BOOT por 5 s com a placa ligada.
 *
 * Sem internet ou sem resposta do ERP a gaveta NÃO abre (falha segura). Para
 * emergência existe a chave física e a "leitura simulada" no próprio ERP.
 *
 * Bibliotecas: WiFiManager (tzapu) e ArduinoJson 7. Placa: "ESP32 Dev Module".
 */
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <WiFiManager.h>
#include <ArduinoJson.h>
#include <Preferences.h>
#include <time.h>
#include "certificados.h"

// ======================= AJUSTES DA MONTAGEM =======================
// Pinos dos relés, na ordem das gavetas 1..8. Confira na serigrafia da sua placa
// (as placas "ESP32 8 relés 5–30 V" mais comuns usam esta sequência).
const int  RELE_PINOS[8]  = {32, 33, 25, 26, 27, 14, 12, 13};
const bool RELE_ATIVO_ALTO = true;      // relé liga com HIGH (troque se o seu ligar com LOW)

// Leitor GM65 na serial 2 (TX do leitor → RX da placa).
const int QR_RX = 16, QR_TX = 17;
const long QR_BAUD = 9600;

// Sensores magnéticos MC-38 (opcionais): -1 = sem sensor naquela gaveta.
// Sugestão de pinos se instalar: {4, 5, 18, 19, 21, 22, 23, 15}.
// Ligação: um fio no pino, outro no GND. Gaveta FECHADA = imã encostado = contato fechado.
const int SENSOR_PINOS[8] = {-1, -1, -1, -1, -1, -1, -1, -1};

// LEDs / bip de aviso (opcionais): -1 = não instalado.
const int LED_VERDE = -1, LED_VERMELHO = -1, BUZZER = -1;
const int BOTAO_CONFIG = 0;             // botão BOOT da placa

const char* SERVIDOR_PADRAO = "https://cherkesian-erp-backend.onrender.com/api/v1";
const int  SEGUNDOS_MAX_ABERTA = 10;    // proteção do solenoide (o ERP manda 5)
const unsigned long ABERTA_DEMAIS_MS = 2UL * 60UL * 1000UL;   // 2 min aberta → avisa o ERP
const unsigned long PING_MS = 5UL * 60UL * 1000UL;            // sinal de vida a cada 5 min

// 1 = aceita "abrir N" pelo cabo USB (Monitor Serial) para testar na bancada.
// SEMPRE volte para 0 antes de instalar no estoque.
#define MODO_BANCADA 0
// ===================================================================

Preferences prefs;
String chaveArmario;
String servidor;
HardwareSerial qr(2);

String bufQr;
unsigned long ultimoByteQr = 0;
String ultimoCodigo;
unsigned long ultimoCodigoEm = 0;
unsigned long ultimoPing = 0;

struct EstadoSensor { bool aberta; unsigned long desde; bool avisou; };
EstadoSensor sensores[8];

// ----------------------------------------------------------------- saídas
void rele(int idx, bool ligar) {
  digitalWrite(RELE_PINOS[idx], (ligar == RELE_ATIVO_ALTO) ? HIGH : LOW);
}
void led(int pino, bool on) { if (pino >= 0) digitalWrite(pino, on ? HIGH : LOW); }
void bip(int ms) { if (BUZZER >= 0) { digitalWrite(BUZZER, HIGH); delay(ms); digitalWrite(BUZZER, LOW); } }

void sinalOk()   { led(LED_VERDE, true); bip(80); }
void sinalErro(int vezes) {
  for (int i = 0; i < vezes; i++) { led(LED_VERMELHO, true); bip(120); delay(150); led(LED_VERMELHO, false); delay(120); }
}

void abrirGaveta(int gaveta, int segundos) {
  if (gaveta < 1 || gaveta > 8) { Serial.printf("Gaveta %d fora da placa (1..8)\n", gaveta); sinalErro(3); return; }
  segundos = constrain(segundos, 1, SEGUNDOS_MAX_ABERTA);
  Serial.printf("ABRINDO gaveta %d por %d s\n", gaveta, segundos);
  sinalOk();
  rele(gaveta - 1, true);
  unsigned long fim = millis() + (unsigned long)segundos * 1000UL;
  while ((long)(fim - millis()) > 0) { delay(20); }
  rele(gaveta - 1, false);
  led(LED_VERDE, false);
}

// ----------------------------------------------------------------- configuração
bool salvarConfig = false;
void aoSalvar() { salvarConfig = true; }

void portalConfiguracao(bool forcar) {
  WiFiManager wm;
  char chaveBuf[90]; strncpy(chaveBuf, chaveArmario.c_str(), sizeof(chaveBuf)); chaveBuf[sizeof(chaveBuf) - 1] = 0;
  char servBuf[120]; strncpy(servBuf, servidor.c_str(), sizeof(servBuf)); servBuf[sizeof(servBuf) - 1] = 0;
  WiFiManagerParameter pChave("chave", "Chave do armário (ERP › Gaveteiro › 🔑)", chaveBuf, sizeof(chaveBuf) - 1, "type='password'");
  WiFiManagerParameter pServ("servidor", "Endereço do ERP", servBuf, sizeof(servBuf) - 1);
  wm.addParameter(&pChave);
  wm.addParameter(&pServ);
  wm.setSaveParamsCallback(aoSalvar);
  wm.setSaveConfigCallback(aoSalvar);
  wm.setConnectTimeout(20);
  wm.setTitle("Gaveteiro Cherkesian");

  char nomeRede[24];
  snprintf(nomeRede, sizeof(nomeRede), "Gaveteiro-%04X", (unsigned)(ESP.getEfuseMac() & 0xFFFF));
  bool ok;
  if (forcar) {
    wm.setConfigPortalTimeout(300);
    ok = wm.startConfigPortal(nomeRede);
  } else {
    wm.setConfigPortalTimeout(chaveArmario.length() ? 180 : 0);  // sem chave: espera configurar
    ok = wm.autoConnect(nomeRede);
  }
  if (salvarConfig) {
    String c = String(pChave.getValue()); c.trim();
    String s = String(pServ.getValue()); s.trim();
    if (c.length()) chaveArmario = c;
    if (s.length()) servidor = s;
    prefs.putString("chave", chaveArmario);
    prefs.putString("servidor", servidor);
    Serial.println("Configuração gravada na placa.");
    salvarConfig = false;
  }
  if (!ok) { Serial.println("Sem Wi-Fi — reiniciando em 5 s."); delay(5000); ESP.restart(); }
}

void verificarBotaoConfig() {
  if (digitalRead(BOTAO_CONFIG) != LOW) return;
  unsigned long ini = millis();
  while (digitalRead(BOTAO_CONFIG) == LOW) {
    if (millis() - ini > 5000) {
      Serial.println("Botão BOOT 5 s: abrindo a configuração.");
      sinalErro(2);
      portalConfiguracao(true);
      return;
    }
    delay(20);
  }
}

// ----------------------------------------------------------------- ERP
bool relogioOk() { return time(nullptr) > 1700000000; }

void acertarRelogio() {
  configTime(-3 * 3600, 0, "pool.ntp.org", "time.google.com");
  for (int i = 0; i < 40 && !relogioOk(); i++) delay(250);
  Serial.println(relogioOk() ? "Relógio acertado." : "Relógio ainda sem hora (HTTPS pode falhar).");
}

// Faz o POST e devolve o código HTTP (ou negativo em erro de rede). `resposta` recebe o corpo.
int postErp(const char* caminho, const String& corpo, String& resposta) {
  if (WiFi.status() != WL_CONNECTED) return -100;
  if (!relogioOk()) acertarRelogio();
  WiFiClientSecure cli;
  cli.setCACert(CA_RAIZES);
  cli.setTimeout(10);
  HTTPClient http;
  http.setTimeout(10000);
  if (!http.begin(cli, servidor + caminho)) return -101;
  http.addHeader("Content-Type", "application/json");
  http.addHeader("x-armario-chave", chaveArmario);
  int st = http.POST(corpo);
  resposta = st > 0 ? http.getString() : String(http.errorToString(st));
  http.end();
  return st;
}

void validarCodigo(const String& codigo) {
  JsonDocument req; req["codigo"] = codigo;
  String corpo; serializeJson(req, corpo);
  String resp;
  led(LED_VERMELHO, false);
  int st = postErp("/gaveteiro/dispositivo/validar", corpo, resp);
  if (st == 401) { Serial.println("ERP recusou a CHAVE do armário — reconfigure (BOOT 5 s)."); sinalErro(5); return; }
  if (st != 200) { Serial.printf("Falha ao falar com o ERP (%d): %s\n", st, resp.c_str()); sinalErro(4); return; }
  JsonDocument r;
  if (deserializeJson(r, resp)) { Serial.println("Resposta do ERP ilegível."); sinalErro(4); return; }
  if (r["abrir"].is<int>()) {
    const char* ret = r["retirada"] | "";
    Serial.printf("Liberado: %s\n", ret);
    abrirGaveta(r["abrir"].as<int>(), r["segundos"] | 5);
  } else {
    Serial.printf("Recusado: %s\n", (const char*)(r["recusado"] | "motivo não informado"));
    sinalErro(2);
  }
}

void enviarEvento(const char* tipo, int gaveta) {
  JsonDocument req; req["tipo"] = tipo;
  if (gaveta > 0) req["gaveta"] = gaveta;
  String corpo; serializeJson(req, corpo);
  String resp;
  int st = postErp("/gaveteiro/dispositivo/evento", corpo, resp);
  Serial.printf("Evento %s gaveta %d → %d\n", tipo, gaveta, st);
}

// ----------------------------------------------------------------- leitor QR
void lerQr() {
  while (qr.available()) {
    char c = (char)qr.read();
    ultimoByteQr = millis();
    if (c == '\r' || c == '\n') { if (bufQr.length()) break; else continue; }
    if (bufQr.length() < 200) bufQr += c;
  }
  // O GM65 termina com CR; se não terminar, 80 ms de silêncio fecham a leitura.
  bool terminou = bufQr.length() && (millis() - ultimoByteQr > 80);
  if (!terminou) return;
  String codigo = bufQr; bufQr = "";
  codigo.trim();
  if (codigo.length() < 6) return;
  // O leitor costuma repetir o mesmo código enquanto o papel está na frente.
  if (codigo == ultimoCodigo && millis() - ultimoCodigoEm < 4000) return;
  ultimoCodigo = codigo; ultimoCodigoEm = millis();
  Serial.println("Código lido (" + String(codigo.length()) + " caracteres)");
  validarCodigo(codigo);
}

// ----------------------------------------------------------------- sensores
void vigiarSensores() {
  for (int i = 0; i < 8; i++) {
    if (SENSOR_PINOS[i] < 0) continue;
    bool aberta = digitalRead(SENSOR_PINOS[i]) == HIGH;   // contato aberto = imã longe
    EstadoSensor& s = sensores[i];
    if (aberta && !s.aberta) { s.aberta = true; s.desde = millis(); s.avisou = false; }
    else if (!aberta && s.aberta) { s.aberta = false; enviarEvento("fechada", i + 1); }
    else if (aberta && !s.avisou && millis() - s.desde > ABERTA_DEMAIS_MS) { s.avisou = true; enviarEvento("aberta_demais", i + 1); }
  }
}

#if MODO_BANCADA
void comandosBancada() {
  if (!Serial.available()) return;
  String l = Serial.readStringUntil('\n'); l.trim();
  if (l.startsWith("abrir ")) abrirGaveta(l.substring(6).toInt(), 3);
  else if (l == "teste") { for (int g = 1; g <= 8; g++) { abrirGaveta(g, 1); delay(400); } }
  else if (l.length()) validarCodigo(l);   // cola um código como se tivesse bipado
}
#endif

// ----------------------------------------------------------------- setup/loop
void setup() {
  // Relés DESLIGADOS antes de qualquer outra coisa: gaveta nunca abre no boot.
  for (int i = 0; i < 8; i++) { pinMode(RELE_PINOS[i], OUTPUT); rele(i, false); }
  Serial.begin(115200);
  delay(200);
  Serial.println("\n=== Gaveteiro Cherkesian ===");
  if (LED_VERDE >= 0) pinMode(LED_VERDE, OUTPUT);
  if (LED_VERMELHO >= 0) pinMode(LED_VERMELHO, OUTPUT);
  if (BUZZER >= 0) pinMode(BUZZER, OUTPUT);
  pinMode(BOTAO_CONFIG, INPUT_PULLUP);
  for (int i = 0; i < 8; i++) {
    if (SENSOR_PINOS[i] >= 0) pinMode(SENSOR_PINOS[i], INPUT_PULLUP);
    sensores[i] = {false, 0, false};
  }

  prefs.begin("gaveteiro", false);
  chaveArmario = prefs.getString("chave", "");
  servidor = prefs.getString("servidor", SERVIDOR_PADRAO);
  if (!servidor.length()) servidor = SERVIDOR_PADRAO;

  WiFi.mode(WIFI_STA);
  portalConfiguracao(false);
  Serial.printf("Wi-Fi ok: %s\n", WiFi.localIP().toString().c_str());
  if (!chaveArmario.length()) Serial.println("ATENÇÃO: sem chave do armário — segure BOOT 5 s para configurar.");
  acertarRelogio();

  qr.begin(QR_BAUD, SERIAL_8N1, QR_RX, QR_TX);
  enviarEvento("ping", 0);
  ultimoPing = millis();
}

void loop() {
  verificarBotaoConfig();
  lerQr();
  vigiarSensores();
#if MODO_BANCADA
  comandosBancada();
#endif
  if (millis() - ultimoPing > PING_MS) { ultimoPing = millis(); enviarEvento("ping", 0); }
  if (WiFi.status() != WL_CONNECTED) { WiFi.reconnect(); delay(500); }
  delay(5);
}
