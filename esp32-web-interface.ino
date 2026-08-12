/* 
  FSWebServer - Example WebServer with SPIFFS backend for esp8266
  Copyright (c) 2015 Hristo Gochkov. All rights reserved.
  This file is part of the ESP8266WebServer library for Arduino environment.
 
  This library is free software; you can redistribute it and/or
  modify it under the terms of the GNU Lesser General Public
  License as published by the Free Software Foundation; either
  version 2.1 of the License, or (at your option) any later version.
  This library is distributed in the hope that it will be useful,
  but WITHOUT ANY WARRANTY; without even the implied warranty of
  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the GNU
  Lesser General Public License for more details.
  You should have received a copy of the GNU Lesser General Public
  License along with this library; if not, write to the Free Software
  Foundation, Inc., 51 Franklin St, Fifth Floor, Boston, MA  02110-1301  USA
  
  upload the contents of the data folder with MkSPIFFS Tool ("ESP8266 Sketch Data Upload" in Tools menu in Arduino IDE)
  or you can upload the contents of a folder if you CD in that folder and run the following command:
  for file in `ls -A1`; do curl -F "file=@$PWD/$file" esp8266fs.local/edit; done
  
  access the sample web page at http://esp8266fs.local
  edit the page by going to http://esp8266fs.local/edit
*/
/*
 * This file is part of the esp8266 web interface
 *
 * Copyright (C) 2018 Johannes Huebner <dev@johanneshuebner.com>
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <http://www.gnu.org/licenses/>.
 *
 */
#include <WiFi.h>
#include <WiFiClient.h>
#include <WebServer.h>
#include <HTTPUpdateServer.h>
#include <ESPmDNS.h>
#include <Preferences.h>
#include <ArduinoOTA.h>
#include <FS.h>
#include <Ticker.h>

#include <SD_MMC.h>
#include "RTClib.h"
#include <ESP32Time.h>
#include <time.h>
#include "driver/uart.h"

#define DBG_OUTPUT_PORT Serial2
#define INVERTER_PORT UART_NUM_0
#define INVERTER_RX 3
#define INVERTER_TX 1
#define UART_TIMEOUT (100 / portTICK_PERIOD_MS)
#define UART_MESSBUF_SIZE 100
#define LED_BUILTIN 13 //clashes with SDIO, need to change to suit hardware and uncomment lines

#define RESERVED_SD_SPACE 2000000000
#define SDIO_BUFFER_SIZE 16384
#define FLUSH_WRITES 60 //flush file every 60 blocks

// Chunk size for chunked-transfer-encoding HTTP responses (handleFileRead()'s
// index.html path, handleCommand()). 1024 was under typical TCP MSS (~1460),
// meaning more packets and more heap-allocated String substrings than
// necessary for a given amount of data; ESP32 has the RAM headroom to batch
// larger without issue.
#define CHUNKED_SEND_BATCH_SIZE 4096

#define MAX_SD_FILES 200

#define LOG_DELAY_VAL 10000

//HardwareSerial Inverter(INVERTER_PORT);

const char* host = "inverter";
bool fastUart = false;
bool fastUartAvailable = true;

// Consecutive sendCommand() calls (in handleCommand() only) whose echo came
// back empty/mismatched -- i.e. the link looks broken at the current baud,
// not just "this particular command had nothing to report". Reset to 0 on
// any good echo. See handleCommand()'s use of COMM_FAILURE_THRESHOLD.
uint8_t consecutiveCommFailures = 0;
const uint8_t COMM_FAILURE_THRESHOLD = 3;

char uartMessBuff[UART_MESSBUF_SIZE];

// Deferred AP reconfiguration: applying WiFi.softAP() immediately deauthenticates
// the very client whose request is asking for the change, so the confirmation
// response has to have a real chance to be transmitted and acknowledged first.
// A single blocking delay() in the request handler isn't enough time for that on
// real hardware, so the actual change is applied a couple of seconds later from
// loop(), after several more handleClient()/background WiFi ticks have run.
bool pendingApChange = false;
String pendingApSSID;
String pendingApPW;
unsigned long pendingApChangeAtMillis = 0;
#define AP_CHANGE_DELAY_MS 2500UL

// Unlike STA credentials, AP config isn't restored by the WiFi driver on its
// own -- confirmed both on real hardware here and by upstream reports
// (espressif/arduino-esp32) that this is expected ESP32 behaviour, not a bug.
// A user-chosen AP name/password would otherwise be lost on every reboot, so
// it's saved explicitly here (NVS via Preferences, separate from -- and more
// reliable than -- the WiFi driver's own internal storage) and re-applied at
// boot in place of the MAC-derived default.
#define AP_PREFS_NAMESPACE "wifiap"
#define AP_PREFS_SSID_KEY "ssid"
#define AP_PREFS_PW_KEY "pw"

void saveApCredentials(const String& ssid, const String& pw)
{
  Preferences prefs;
  prefs.begin(AP_PREFS_NAMESPACE, false);
  prefs.putString(AP_PREFS_SSID_KEY, ssid);
  prefs.putString(AP_PREFS_PW_KEY, pw);
  prefs.end();
}

// Returns true and fills ssid/pw if a previously-saved custom AP name exists.
bool loadApCredentials(String& ssid, String& pw)
{
  Preferences prefs;
  prefs.begin(AP_PREFS_NAMESPACE, true);
  ssid = prefs.getString(AP_PREFS_SSID_KEY, "");
  pw = prefs.getString(AP_PREFS_PW_KEY, "");
  prefs.end();
  return ssid.length() > 0;
}

WebServer server(80);
HTTPUpdateServer updater;
//holds the current upload
File fsUploadFile;
Ticker sta_tick;

//SWD over ESP8266
/*
  https://github.com/scanlime/esp8266-arm-swd
*/
#include <StreamString.h>

RTC_PCF8523 ext_rtc;
ESP32Time int_rtc;
bool haveRTC = false;
bool haveSDCard = false;
bool fastLoggingEnabled = true;
bool fastLoggingActive = false;
uint8_t SDIObuffer[SDIO_BUFFER_SIZE];
uint16_t indexSDIObuffer = 0;
uint16_t blockCountSD = 0;
File dataFile;
int startLogAttempt = 0;

// RTC and SD_MMC are both optional peripherals that may not be physically
// present, and neither is needed synchronously right after setup() returns --
// haveRTC/haveSDCard are only ever consumed later, from loop() or on-demand
// web requests. SD_MMC.begin() in particular can hang indefinitely with no
// card inserted (confirmed on at least one board/ESP-IDF combination), which
// would otherwise block WiFi and the web server from ever starting; RTC init
// hasn't been observed to hang the same way, but is treated the same way on
// general principle -- a missing/misbehaving peripheral shouldn't be able to
// hold up boot at all. Both run in background tasks, supervised by
// peripheralInitTask() below, which setup() fires and forgets: it never waits
// on either one. Each gets its own bounded timeout and, like the single
// blocking calls this replaces, neither retries after that -- if a task
// hasn't finished by its deadline, it's force-deleted rather than left
// running forever, and the corresponding have* flag just stays false for the
// rest of this boot. Killing a task mid-call is only safe here because
// nothing else touches that peripheral for the remainder of the session in
// that case, so there's no leftover driver/mutex state anything could later
// trip over.
#define RTC_INIT_TIMEOUT_MS 2000UL
#define SD_MMC_INIT_TIMEOUT_MS 5000UL
volatile bool rtcInitDone = false;
volatile bool sdMmcInitDone = false;

static void rtcInitTask(void *param)
{
  if (ext_rtc.begin())
  {
    haveRTC = true;
    DBG_OUTPUT_PORT.println("External RTC found");
    if (! ext_rtc.initialized() || ext_rtc.lostPower())
    {
      DBG_OUTPUT_PORT.println("RTC is NOT initialized, setting to build time");
      ext_rtc.adjust(DateTime(F(__DATE__), F(__TIME__)));
    }

    ext_rtc.start();
    DateTime now = ext_rtc.now();
    int_rtc.setTime(now.unixtime());
  }
  else
    DBG_OUTPUT_PORT.println("No RTC found, defaulting to sequential file names");
  rtcInitDone = true;
  vTaskDelete(NULL);
}

static void sdMmcInitTask(void *param)
{
  if (SD_MMC.begin()) {
    DBG_OUTPUT_PORT.println("Started SD_MMC");
    haveSDCard = true;
  }
  else
    DBG_OUTPUT_PORT.println("Couldn't start SD_MMC");
  sdMmcInitDone = true;
  vTaskDelete(NULL);
}

static void peripheralInitTask(void *param)
{
  TaskHandle_t rtcTaskHandle = NULL;
  TaskHandle_t sdMmcTaskHandle = NULL;
  xTaskCreate(rtcInitTask, "rtcInit", 4096, NULL, 1, &rtcTaskHandle);
  xTaskCreate(sdMmcInitTask, "sdMmcInit", 8192, NULL, 1, &sdMmcTaskHandle);

  // "Settled" = either finished normally or hit its own timeout and got
  // force-deleted below -- either way, nothing left to watch for that one.
  bool rtcSettled = false, sdMmcSettled = false;
  for (unsigned long waited = 0; !(rtcSettled && sdMmcSettled); waited += 100) {
    delay(100);
    if (!rtcSettled && (rtcInitDone || waited >= RTC_INIT_TIMEOUT_MS)) {
      if (!rtcInitDone) {
        DBG_OUTPUT_PORT.println("RTC init timed out, abandoning until reboot");
        vTaskDelete(rtcTaskHandle);
      }
      rtcSettled = true;
    }
    if (!sdMmcSettled && (sdMmcInitDone || waited >= SD_MMC_INIT_TIMEOUT_MS)) {
      if (!sdMmcInitDone) {
        DBG_OUTPUT_PORT.println("SD_MMC init timed out, abandoning until reboot");
        vTaskDelete(sdMmcTaskHandle);
      }
      sdMmcSettled = true;
    }
  }
  vTaskDelete(NULL);
}

bool createNextSDFile()
{
  char filename[50];

  uint32_t nextFileIndex = deleteOldest(RESERVED_SD_SPACE);

  if(haveRTC)
    nextFileIndex = 0; //have a date so restart index from 0 (still needed in case serial stream fails to start)

  do
  {
    if(haveRTC)
      snprintf(filename, 50, "/%d-%02d-%02d-%02d-%02d-%02d_%d.bin", int_rtc.getYear(), int_rtc.getMonth(), int_rtc.getDay(), int_rtc.getHour(), int_rtc.getMinute(), int_rtc.getSecond(), nextFileIndex++);
    else
      snprintf(filename, 50, "/%010d.bin", nextFileIndex++);
  }
  while(SD_MMC.exists(filename));
      
  dataFile = SD_MMC.open(filename, FILE_WRITE);
  if (dataFile) 
  {
    dataFile.flush(); //make sure FAT updated for debugging purposes
    DBG_OUTPUT_PORT.println("Created file: " + String(filename)); 
    return true;
  }
  else
    return false;
}

uint32_t deleteOldest(uint64_t spaceRequired)
{
  time_t oldestTime = 0;
  File root, file;
  String oldestFileName;
  uint64_t spaceRem;
  time_t t;
  uint32_t nextIndex = 0;
  uint32_t fileCount = 0;
  
  spaceRem = SD_MMC.totalBytes() - SD_MMC.usedBytes();

  DBG_OUTPUT_PORT.println("Space Required = " + formatBytes(spaceRequired));
  DBG_OUTPUT_PORT.println("Space Remaining = " + formatBytes(spaceRem));
  
  do
  {
    root = SD_MMC.open("/");
    
    oldestTime = 0;
    fileCount = 0;
    while(file = root.openNextFile())
    {
      if(haveRTC)
        t = file.getLastWrite();
      else
      {
        String fname = file.name();
        fname.remove(0,1); //lose starting /
        t = fname.toInt()+1; //make sure 0 special case isnt used
        if(t > nextIndex)
          nextIndex = t;
      }
      if(!file.isDirectory())
      {
        fileCount++;
        if((oldestTime==0) || (t<oldestTime))
        {
          oldestTime = t;
          oldestFileName = "/";
          oldestFileName += file.name();
        }
      }
      file.close();
    }  
    root.close();

    if((spaceRem < spaceRequired) || (fileCount >= MAX_SD_FILES))
    {
      if(oldestFileName.length() > 0)
      {
        
        if(SD_MMC.remove(oldestFileName))
          DBG_OUTPUT_PORT.println("Deleted file: " + oldestFileName);
        else
          DBG_OUTPUT_PORT.println("Couldn't delete: " + oldestFileName);
      }
      else
      {
        DBG_OUTPUT_PORT.println("No files found, can't free space");
        break;//no files so can do no more
      }
    }

    spaceRem = SD_MMC.totalBytes() - SD_MMC.usedBytes();
  } while((spaceRem < spaceRequired) || (fileCount >= MAX_SD_FILES));


  return(nextIndex);
}

//format bytes
String formatBytes(uint64_t bytes){
  if (bytes < 1024){
    return String(bytes)+"B";
  } else if(bytes < (1024 * 1024)){
    return String(bytes/1024.0)+"KB";
  } else if(bytes < (1024 * 1024 * 1024)){
    return String(bytes/1024.0/1024.0)+"MB";
  } else {
    return String(bytes/1024.0/1024.0/1024.0)+"GB";
  }
}

// CACHE VERSIONING
// data/.cache-version holds "<build_epoch>_vN". build_epoch is written fresh by
// scripts/generate_cache_version.py before every build (never hand-edited or
// tracked in git); N is a mutation counter this firmware increments whenever a
// file is uploaded/deleted/created through /edit, so a runtime file replacement
// busts caches too, not just a fresh flash. index.html itself is a plain static
// file with no version baked into it -- assetloader.js (see handleAssetLoader())
// carries this value instead, and resolves every data-src/data-href element in
// index.html to it at load time. Any URL that ends up with a "?v=" argument
// gets a long-lived Cache-Control header, since the URL itself is what
// invalidates the cache -- not scoped to index.html's assets specifically.
const char* CACHE_VERSION_PATH = "/.cache-version";
const char* CACHE_VERSION_PLACEHOLDER = "__CACHE_VERSION__";

// index.html no longer carries the cache version itself (see handleFileRead()
// -- it's a plain static file now, gzippable/raw-streamed like everything
// else, referencing every local asset via data-src/data-href instead of a
// literal src/href). Every data-src/data-href element in it gets resolved at
// load time by assetloader.js, which needs the current version -- this
// serves that file with CACHE_VERSION_PLACEHOLDER substituted in, generated
// fresh on every request (never written to SPIFFS) since it's small enough
// that redoing this per request costs nothing, unlike the ~25KB index.html
// this replaced doing the same trick for (see index.html's own 54-occurrence
// version of this same substitution, before this existed, if comparing
// against history).
void handleAssetLoader(){
  server.client().setNoDelay(1);
  File file = SPIFFS.open("/assetloader.js", "r");
  if(!file) {server.send(404, "text/plain", "FileNotFound"); return;}
  String content = file.readString();
  file.close();
  content.replace(CACHE_VERSION_PLACEHOLDER, readCacheVersion());
  // Must never be cached -- it's the one file that always has to reflect the
  // current version, same reasoning as .cache-version itself.
  server.sendHeader("Cache-Control", "no-cache, no-store, must-revalidate");
  server.send(200, "application/javascript", content);
}

// Format is "<digits>_v<digits>" -- checks the whole shape, not just "is it present",
// since SPIFFS writes aren't atomic and a power loss mid-write to this file could
// leave it non-empty but truncated/garbled rather than cleanly missing.
bool isValidCacheVersion(const String& v){
  int sep = v.indexOf("_v");
  if(sep <= 0) return false;
  String epochPart = v.substring(0, sep);
  String counterPart = v.substring(sep + 2);
  if(counterPart.length() == 0) return false;
  for(unsigned int i = 0; i < epochPart.length(); i++)
    if(!isDigit(epochPart[i])) return false;
  for(unsigned int i = 0; i < counterPart.length(); i++)
    if(!isDigit(counterPart[i])) return false;
  return true;
}

String readCacheVersion(){
  File f = SPIFFS.open(CACHE_VERSION_PATH, "r");
  String v = f ? f.readString() : String();
  if(f) f.close();
  v.trim();
  // Missing, empty, or malformed (partial write, corruption, etc.) all mean our
  // own versioning is broken -- a fixed fallback like "0_v0" would be worse than
  // no caching at all, since every request would resolve to the same value and
  // get cached forever (immutable, 1-year max-age), silently locking in stale
  // content across any real changes that happen while it's broken. millis()
  // changes on every call, so this instead makes every request effectively
  // uncacheable until the file is restored -- degrading back to today's "no
  // caching" baseline rather than to something actively wrong.
  if(!isValidCacheVersion(v)) return "nocache-" + String(millis());
  return v;
}

void bumpCacheVersion(){
  String current = readCacheVersion();
  String epochPart;
  long n;
  if(isValidCacheVersion(current)){
    int sep = current.indexOf("_v");
    epochPart = current.substring(0, sep);
    n = current.substring(sep + 2).toInt();
  } else {
    // current is one of readCacheVersion()'s own "nocache-<millis>" fallbacks
    // (or otherwise unparseable) -- start a fresh, well-formed lineage instead
    // of appending "_v1" onto text that would never pass validation, which
    // would leave versioning permanently stuck in the degraded no-caching state
    // even after a successful write.
    epochPart = String(millis());
    n = 0;
  }
  n++;
  File f = SPIFFS.open(CACHE_VERSION_PATH, "w");
  if(f){
    f.print(epochPart + "_v" + String(n));
    f.close();
  }
}

String getContentType(String filename){
  if(server.hasArg("download")) return "application/octet-stream";
  else if(filename.endsWith(".bin")) return "application/octet-stream";
  else if(filename.endsWith(".htm")) return "text/html";
  else if(filename.endsWith(".html")) return "text/html";
  else if(filename.endsWith(".css")) return "text/css";
  else if(filename.endsWith(".js")) return "application/javascript";
  else if(filename.endsWith(".png")) return "image/png";
  else if(filename.endsWith(".gif")) return "image/gif";
  else if(filename.endsWith(".jpg")) return "image/jpeg";
  else if(filename.endsWith(".ico")) return "image/x-icon";
  else if(filename.endsWith(".xml")) return "text/xml";
  else if(filename.endsWith(".pdf")) return "application/x-pdf";
  else if(filename.endsWith(".zip")) return "application/x-zip";
  else if(filename.endsWith(".gz")) return "application/x-gzip";
  return "text/plain";
}

bool handleFileRead(String path){
  //DBG_OUTPUT_PORT.println("handleFileRead: " + path);
  // setNoDelay() only has an effect on the client object for the connection
  // that's actually active right now -- calling it once in setup() (as this
  // used to) is a no-op, since no client exists yet at that point. Without
  // TCP_NODELAY, Nagle's algorithm can add tens to hundreds of ms to each of
  // the chunked writes below and in streamFile(), which is especially costly
  // here since this function serves every static asset a page load requests.
  server.client().setNoDelay(1);
  if(path.endsWith("/")) path += "index.html";
  String filename = path.substring(path.lastIndexOf('/') + 1);
  String contentType = getContentType(path);

  // index.html used to carry a __CACHE_VERSION__ placeholder in its asset URLs
  // and need per-request read+substitute (see assetloader.js and
  // handleAssetLoader() for where that moved to) -- now it's a plain static
  // file like everything else, served through the same path as any other
  // asset below, including the pre-gzipped .gz sibling.
  String pathWithGz = path + ".gz";
  if(SPIFFS.exists(pathWithGz) || SPIFFS.exists(path)){
    if(SPIFFS.exists(pathWithGz))
      path += ".gz";
    // The presence of a "v" argument means this request came from a
    // ?v=<cache version> URL, which only ever changes when the file's
    // content does -- safe to cache aggressively. .cache-version itself is the
    // one specific exception: it's the mutable source of truth this whole
    // scheme reads from, so it must always be treated as fresh, never handed
    // a long-lived cache header. Scoped to that exact filename, not dotfiles
    // in general -- any other file, dotfile or not, still gets the standard
    // caching/cache-busting treatment above.
    if(server.hasArg("v") && filename != ".cache-version")
      server.sendHeader("Cache-Control", "public, max-age=31536000, immutable");
    File file = SPIFFS.open(path, "r");
    size_t sent = server.streamFile(file, contentType);
    file.close();
    return true;
  }

  // subscription.js only exists once a user has actually subscribed to a
  // Parameter Database set -- see index.js's "var subscription;" (every
  // consumer already treats undefined the same as a loaded-but-empty file,
  // so this is safe at the JS level) and wherever the /edit upload/delete
  // path creates/removes it. Absent is the normal, expected state for most
  // installs, not an error -- without this, every single page load wastes a
  // request on a 404 for a file that's supposed to be missing. Cached the
  // same as a real asset once the request carries "?v=" (from index.html's
  // own cache-version-bearing URL), so that cost is paid at most once per
  // cache-version, not once per load.
  if(filename == "subscription.js"){
    if(server.hasArg("v"))
      server.sendHeader("Cache-Control", "public, max-age=31536000, immutable");
    server.send(200, "application/javascript", "");
    return true;
  }

  //try download from the sdcard
  if (haveSDCard) {
    DBG_OUTPUT_PORT.print("handleFileRead Trying SD Card: ");
    DBG_OUTPUT_PORT.println(path);
    DBG_OUTPUT_PORT.print("SD_MMC.exists: ");
    DBG_OUTPUT_PORT.println(SD_MMC.exists( path));

    if (SD_MMC.exists(path)) {
      File file = SD_MMC.open(path, "r");
      size_t sent = server.streamFile(file, contentType);
      file.close();
    return true;
    }
  }
  return false;
}

// Removes a stale .gz sibling after `path`'s uncompressed content changes or
// is deleted, so handleFileRead()'s .gz-preferring lookup (SPIFFS.exists(gz)
// || SPIFFS.exists(plain)) can't keep serving mismatched compressed content,
// or keep "deleting" a file only for its .gz copy to still be served. Falls
// back to serving the fresh uncompressed file (or nothing, if deleted) until
// a matching .gz is provided again -- e.g. the next full build+upload of the
// data/ filesystem image. Skipped when `path` itself already ends in ".gz",
// so uploading a real .gz directly doesn't cascade into looking for a
// nonsensical ".gz.gz".
void removeStaleGz(String path){
  if(path.endsWith(".gz")) return;
  String gzPath = path + ".gz";
  if(SPIFFS.exists(gzPath)){
    SPIFFS.remove(gzPath);
    //DBG_OUTPUT_PORT.println("removeStaleGz: removed stale " + gzPath);
  }
}

void handleFileUpload(){
  if(server.uri() != "/edit") return;
  HTTPUpload& upload = server.upload();
  if(upload.status == UPLOAD_FILE_START){
    String filename = upload.filename;
    if(!filename.startsWith("/")) filename = "/"+filename;
    //DBG_OUTPUT_PORT.print("handleFileUpload Name: "); DBG_OUTPUT_PORT.println(filename);
    fsUploadFile = SPIFFS.open(filename, "w");
    filename = String();
  } else if(upload.status == UPLOAD_FILE_WRITE){
    //DBG_OUTPUT_PORT.print("handleFileUpload Data: "); DBG_OUTPUT_PORT.println(upload.currentSize);
    if(fsUploadFile)
      fsUploadFile.write(upload.buf, upload.currentSize);
  } else if(upload.status == UPLOAD_FILE_END){
    if(fsUploadFile){
      String path = String(fsUploadFile.name());
      fsUploadFile.close();
      removeStaleGz(path);
      bumpCacheVersion();
    }
    //DBG_OUTPUT_PORT.print("handleFileUpload Size: "); DBG_OUTPUT_PORT.println(upload.totalSize);
  } else if(upload.status == UPLOAD_FILE_ABORTED){
    // Client disconnected mid-upload -- without this, fsUploadFile stays open
    // forever, since UPLOAD_FILE_END never fires for an aborted transfer.
    if(fsUploadFile)
      fsUploadFile.close();
  }
}

void handleFileDelete(){
  if(server.args() == 0) return server.send(500, "text/plain", "BAD ARGS");
  String path = server.arg(0);
  //DBG_OUTPUT_PORT.println("handleFileDelete: " + path);
  if(path == "/")
    return server.send(500, "text/plain", "BAD PATH");
  if(!SPIFFS.exists(path))
    return server.send(404, "text/plain", "FileNotFound");
  SPIFFS.remove(path);
  removeStaleGz(path);
  bumpCacheVersion();
  server.send(200, "text/plain", "");
  path = String();
}

void handleFileCreate(){
  if(server.args() == 0)
    return server.send(500, "text/plain", "BAD ARGS");
  String path = server.arg(0);
  //DBG_OUTPUT_PORT.println("handleFileCreate: " + path);
  if(path == "/")
    return server.send(500, "text/plain", "BAD PATH");
  if(SPIFFS.exists(path))
    return server.send(500, "text/plain", "FILE EXISTS");
  File file = SPIFFS.open(path, "w");
  if(file)
    file.close();
  else
    return server.send(500, "text/plain", "CREATE FAILED");
  // Cleans up an orphaned .gz left over from before this existed, or from a
  // file of the same name having been deleted and recreated -- unlikely in
  // practice since SPIFFS.exists(path) above already guards against
  // recreating an existing file, but a stale .gz can still be around if
  // only the plain file was ever removed.
  removeStaleGz(path);
  bumpCacheVersion();
  server.send(200, "text/plain", "");
  path = String();
}

void handleRTCNow() {
  String output = "{ \"now\":\"";
  if (haveRTC) {
    DateTime t = ext_rtc.now();
    output += t.timestamp();
  } else {
    output += "NO RTC";
  }
  output += "\"}";
  server.send(200, "text/json", output);
}

void handleRTCSet() {

 if (server.hasArg("timestamp")) {
    String timestamp = server.arg("timestamp");
    server.send(200, "text/json", "{\"result\":\"" + timestamp + "\"}");
    DateTime now = DateTime(timestamp.toInt());
    ext_rtc.adjust(now);
    int_rtc.setTime(now.unixtime());  
    handleRTCNow();
 } else {
    server.send(500, "text/json", "{\"result\":\"timestamp missing\"}");

 }
}
void handleSdCardDeleteAll() {
    if (haveSDCard) {
      File root, file;
      if (haveSDCard) {
        root = SD_MMC.open("/");
        while(file = root.openNextFile())
        {
          String filename = file.name();
          if(SD_MMC.remove("/" + filename))
            DBG_OUTPUT_PORT.println("Deleted file: " + filename);
          else
            DBG_OUTPUT_PORT.println("Couldn't delete: " + filename);
          file.close();
          }
        root.close();
      }
    }

    server.send(200, "text/json", "{\"result\": \"done\"}");

}
void handleSdCardList() {
  
  if (!haveSDCard) {
    server.send(200, "text/json", "{\"error\": \"No SD Card\"}");
    return;
  }
  File root = SD_MMC.open("/");
  if(!root){
    server.send(200, "text/json", "{\"error\": \"Failed to open directory\"}");
    return;
  }
  if(!root.isDirectory()){
    root.close();
    server.send(200, "text/json", "{\"error\": \"Root is not a directory\"}");
    return;
  }
  File sdFile = root.openNextFile();
  String output = "[";
  // See the matching comment in handleCommand() -- same String::concat()
  // growth-strategy issue, same fix. Up to 200 filenames here, so a smaller
  // upfront reserve than handleCommand()'s is enough to avoid the same
  // per-iteration realloc-and-copy pattern.
  output.reserve(8192);
  int count = 0;
  while(sdFile && count < 200){
    if (output != "[") output += ',';
    output += "\"";
    output += String(sdFile.name());
    output += "\"";
    sdFile.close();
    sdFile = root.openNextFile();

    count++;
  }
  // If the loop stopped because count hit the 200 cap rather than the file
  // list being exhausted, the file already fetched for the next iteration
  // (that never happened) is still open -- close() on an already-invalid
  // File (the list-exhausted case) is a safe no-op.
  sdFile.close();
  root.close();
  output += "]";
  server.send(200, "text/json", output);
  return;
}

void handleFileList() {
  String path = "/";
  if(server.hasArg("dir"))
    path = server.arg("dir");
  //DBG_OUTPUT_PORT.println("handleFileList: " + path);
  File root = SPIFFS.open(path);
  String output = "[";
  // See the matching comment in handleCommand() -- same String::concat()
  // growth-strategy issue, same fix. No hard cap on file count here (unlike
  // handleSdCardList()'s 200), so this only covers the common case well;
  // still strictly better than reserving nothing.
  output.reserve(4096);

  if(!root){
    // Previously returned with no response at all here, leaving the client
    // hanging/timing out instead of getting a clean error -- same failure
    // handleSdCardList() already reports properly.
    server.send(200, "text/json", "{\"error\": \"Failed to open directory\"}");
    return;
  }

  File file = root.openNextFile();
  while(file){
    if (output != "[") output += ',';
    bool isDir = false;
    output += "{\"type\":\"";
    output += file.isDirectory()?"dir":"file";
    output += "\",\"name\":\"";
    output += String(file.name());
    output += "\"}";
    file.close();
    file = root.openNextFile();
  }
  root.close();

  output += "]";
  server.send(200, "text/json", output);
}

// static void sendCommand(String cmd)
// {
//   DBG_OUTPUT_PORT.println("Sending '" + cmd + "' to inverter");
//   Inverter.print("\n");
//   delay(1);
//   while(Inverter.available())
//     Inverter.read(); //flush all previous output
//   Inverter.print(cmd);
//   Inverter.print("\n");
//   Inverter.readStringUntil('\n'); //consume echo  
// }

// Reads bytes until '\n' or the read times out, returning what was read (not
// including the terminator). Needed wherever the actual line content matters
// (the command echo, and the response line(s) following it) -- unlike a
// plain discard-to-terminator read, which is fine when nothing needs to
// inspect what was skipped.
String uart_readLine()
{
  String line;
  char c;
  while (uart_read_bytes(INVERTER_PORT, &c, 1, UART_TIMEOUT) > 0 && c != '\n')
  {
    if (line.length() < UART_MESSBUF_SIZE) line += c;
  }
  return line;
}

bool uart_readStartsWith(const char *val)
{
  bool retVal = false;
  int rxBytes = uart_read_bytes(INVERTER_PORT, uartMessBuff, strnlen(val,UART_MESSBUF_SIZE), UART_TIMEOUT);
  if(rxBytes >= strnlen(val,UART_MESSBUF_SIZE))
  {
    if(strncmp(val, uartMessBuff, strnlen(val,UART_MESSBUF_SIZE))==0)
      retVal = true;
    uartMessBuff[rxBytes] = 0;
    DBG_OUTPUT_PORT.println(uartMessBuff);
  }
  return retVal;
}



// Returns the echoed command line (PROTOCOL.md: "Commands must be echoed
// back") -- confirmed unconditional and ahead of any command dispatch
// directly in libopeninv's Terminal::Run() (the shared UART-terminal library
// stm32-sine and its siblings use). On a healthy link at the current baud
// this equals cmd exactly; empty (timeout) or anything else indicates the
// link is broken/mismatched right now, independent of whatever response
// follows.
static String sendCommand(String cmd)
{
  DBG_OUTPUT_PORT.println("Sending '" + cmd + "' to inverter");
  //Inverter.print("\n");
  uart_write_bytes(INVERTER_PORT, "\n", 1);
  delay(1);
  //while(Inverter.available())
  //  Inverter.read(); //flush all previous output
  uart_flush(INVERTER_PORT);
  //Inverter.print(cmd);
  uart_write_bytes(INVERTER_PORT, cmd.c_str(), cmd.length());
  //Inverter.print("\n");
  uart_write_bytes(INVERTER_PORT, "\n", 1);
  String echo = uart_readLine();
  echo.trim();
  return echo;
}

static void handleCommand() {
  // See the matching comment in handleFileRead() -- this is the other place
  // that sends a chunked response, so it benefits from the same fix.
  server.client().setNoDelay(1);
  const int cmdBufSize = 128;
  if(!server.hasArg("cmd")) {server.send(500, "text/plain", "BAD ARGS"); return;}

  String cmd = server.arg("cmd").substring(0, cmdBufSize);
  int repeat = 0;
  char buffer[255];
  size_t len = 0;
  String output;
  // String::concat() (used below in the read loop) only ever grows the
  // underlying buffer to the exact new size plus ~16 bytes of fixed slack
  // (confirmed directly in arduino-esp32's WString.cpp) -- without a single
  // upfront reserve(), a response this size (cmd=json commonly reaches
  // ~18KB) means a full realloc-and-copy of everything accumulated so far
  // on nearly every one of the ~255-byte reads below, repeated every time
  // this endpoint is polled (every 2s while the dashboard is open).
  output.reserve(20000);

  if (server.hasArg("repeat"))
    repeat = server.arg("repeat").toInt();

  if (!fastUart && fastUartAvailable)
  {
    sendCommand("fastuart");
    // Response format differs across openinverter firmware versions --
    // confirmed directly in jsphuebner/libopeninv (the shared UART-terminal
    // library stm32-sine and its siblings use): current versions'
    // Terminal::FastUart() sends "\nOK\r\n" -- a leading blank line before
    // OK -- while older/differently-pinned firmware sends "OK\r\n"
    // immediately, no leading blank line. Per this project's own
    // PROTOCOL.md, the only guarantee is the response "must begin OK", so
    // read one line and only chase a second if more is already waiting --
    // that way genuine silence (no peer there) resolves in one read, not
    // two.
    String response = uart_readLine();
    response.trim();
    size_t avail = 0;
    uart_get_buffered_data_len(INVERTER_PORT, &avail);
    if (response.length() == 0 && avail > 0)
    {
      response = uart_readLine();
      response.trim();
    }

    // Firmware that doesn't support fastuart at all responds either
    // "fastuart not available" (explicitly disabled -- confirmed in
    // libopeninv's Terminal::FastUart(), gated on its allowFastUart
    // constructor arg, e.g. stm32-vcu ties this to its RS232 mode) or the
    // generic "Unknown command sequence" (older firmware that never
    // registered the command at all, confirmed via the same source --
    // falls through to the normal unknown-command path). Either means stop
    // retrying every request. Empty/timeout means the peer just isn't there
    // yet (e.g. not powered on before the ESP), so fastUart and
    // fastUartAvailable are both left as-is and the next poll retries the
    // whole handshake -- that's what makes this boot-order independent.
    if (response.startsWith("OK"))
    {
      uart_set_baudrate(INVERTER_PORT, 921600);
      fastUart = true;
      consecutiveCommFailures = 0;
    }
    else if (response.startsWith("fastuart not available") || response.startsWith("Unknown command sequence"))
    {
      fastUartAvailable = false;
    }
  }

  String echo = sendCommand(cmd);
  if (echo == cmd)
  {
    consecutiveCommFailures = 0;
  }
  else if (fastUart && ++consecutiveCommFailures >= COMM_FAILURE_THRESHOLD)
  {
    // The link looked fine at handshake time but has now gone quiet/garbled
    // for several requests in a row -- e.g. the inverter/simulator lost
    // power or rebooted mid-session. Drop back to the default baud so the
    // *next* request re-runs the handshake above, instead of continuing to
    // talk at a baud rate the peer may no longer be listening at. A single
    // bad echo isn't enough on its own -- that's as likely to be one-off
    // line noise (or the peer legitimately still finishing its previous
    // response -- libopeninv's Terminal::Run() disables its UART receiver
    // while processing a command, per its own "Do not accept a new command
    // while processing the current one" comment, so a command sent too
    // soon after a slow response is silently dropped there, not queued) as
    // an actual break, and re-handshaking costs a couple of round trips
    // that aren't worth paying for a false alarm.
    uart_set_baudrate(INVERTER_PORT, 115200);
    fastUart = false;
    consecutiveCommFailures = 0;
  }

  // Serial.readBytes()/uart_read_bytes() resets its own internal timeout on
  // every byte received, so this loop's "keep reading as long as data keeps
  // arriving" condition (len > 0) has no ceiling of its own -- correct for
  // draining a large, slow-but-genuine reply without giving up early, but
  // the same property means a link that never quite goes silent could keep
  // this loop, and the HTTP request, running forever. Cap total elapsed
  // time generously rather than removing the per-byte "still receiving"
  // check -- ~18KB at even the slower 115200 baud is under 2s, and this
  // needs margin above that to also cover a large `repeat` count's multiple
  // exchanges, not just a single json dump.
  const unsigned long replyTimeoutMs = 10000;
  unsigned long replyStart = millis();
  do {
    memset(buffer,0,sizeof(buffer));
    //len = Inverter.readBytes(buffer, sizeof(buffer) - 1);
    len = uart_read_bytes(INVERTER_PORT, buffer, sizeof(buffer), UART_TIMEOUT);
    if(len > 0) output.concat(buffer, len);// += buffer;

    if (repeat)
    {
      repeat--;
      //Inverter.print("!");
      uart_write_bytes(INVERTER_PORT, "!", 1);
      //Inverter.readBytes(buffer, 1); //consume "!"
      uart_read_bytes(INVERTER_PORT, buffer, 1, UART_TIMEOUT);
    }
  } while (len > 0 && millis() - replyStart < replyTimeoutMs);
  DBG_OUTPUT_PORT.println(output);
  server.sendHeader("Access-Control-Allow-Origin","*");

  // NOTE: this used to be a single length-explicit server.send(200, ..., output)
  // call. Confirmed on real esp8266 hardware (this project's sibling UI, same
  // WebServer library lineage) that this pattern causes ERR_CONTENT_LENGTH_MISMATCH:
  // WebServer's send() and sendContent() both bottom out in the same Stream
  // send loop, which already chunks by the TCP buffer's actual availableForWrite()
  // regardless of how big a buffer you hand it in one call -- the real difference
  // is which HTTP framing gets used. setContentLength(CONTENT_LENGTH_UNKNOWN)
  // below makes the header Transfer-Encoding: chunked instead of Content-Length,
  // and each sendContent() call becomes one self-delimited chunk on the wire. A
  // Content-Length response holds the entire transfer to one exact byte-count
  // promise from the first byte; if the connection ends even slightly short of
  // that for any reason, the browser's diagnosis is specifically
  // ERR_CONTENT_LENGTH_MISMATCH. Chunked framing has no such cumulative promise
  // to violate. Unlike esp8266's version of this function, `output` here is
  // already read to completion before any network I/O happens (no interleaved
  // UART-read/network-send risk to guard against), so no malloc'd-buffer change
  // is needed to go with this -- only the send mechanism itself.
  server.setContentLength(CONTENT_LENGTH_UNKNOWN);
  server.send(200, "text/json", "");

  // Batched (rather than one sendContent() per small UART-sized chunk) purely to
  // avoid one TCP packet per tiny chunk -- all reading is done by this point, so
  // these calls can take however long they take without risking UART data loss.
  for (size_t offset = 0; offset < output.length(); offset += CHUNKED_SEND_BATCH_SIZE)
  {
    server.sendContent(output.substring(offset, offset + CHUNKED_SEND_BATCH_SIZE));
  }

  // Chunked transfer encoding (CONTENT_LENGTH_UNKNOWN above) needs an explicit
  // final empty chunk to terminate correctly.
  server.sendContent("");
}

static uint32_t crc32_word(uint32_t Crc, uint32_t Data)
{
  int i;

  Crc = Crc ^ Data;

  for(i=0; i<32; i++)
    if (Crc & 0x80000000)
      Crc = (Crc << 1) ^ 0x04C11DB7; // Polynomial used in STM32
    else
      Crc = (Crc << 1);

  return(Crc);
}

static uint32_t crc32(uint32_t* data, uint32_t len, uint32_t crc)
{
   for (uint32_t i = 0; i < len; i++)
      crc = crc32_word(crc, data[i]);
   return crc;
}


static void handleUpdate()
{
  if(!server.hasArg("step") || !server.hasArg("file")) {server.send(500, "text/plain", "BAD ARGS"); return;}

  // MAX_PAGE_SIZE_BYTES bounds a fixed-size stack buffer below -- pagesize is
  // client-supplied, and sizing a stack array directly from it (as this used to)
  // let an oversized value overflow the stack and crash the device. Resolved
  // (and clamped) before computing `pages` too: that used to run against the
  // still-default 1024 regardless of a pagesize override applied afterward,
  // reporting a page count that didn't match the chunking actually used below.
  const size_t MAX_PAGE_SIZE_BYTES = 4096;
  size_t PAGE_SIZE_BYTES = 1024;
  if (server.hasArg("pagesize"))
  {
    long requestedPageSize = server.arg("pagesize").toInt();
    if (requestedPageSize > 0 && (size_t)requestedPageSize <= MAX_PAGE_SIZE_BYTES)
      PAGE_SIZE_BYTES = requestedPageSize;
  }

  int step = server.arg("step").toInt();
  File file = SPIFFS.open(server.arg("file"), "r");
  // Without this, a bad/missing "file" argument silently proceeds: an
  // invalid File returns 0 from size()/readBytes(), and the padding loop
  // below (step != -1 branch) fills the entire page buffer with 0xFF --
  // transmitting a blank filler page to the inverter's firmware bootloader
  // instead of failing with an error.
  if(!file) {server.send(500, "text/plain", "FILE NOT FOUND"); return;}
  uint8_t pages = (file.size() + PAGE_SIZE_BYTES - 1) / PAGE_SIZE_BYTES;
  String message;

  if (step == -1)
  {
    //int c;
    char c;
    sendCommand("reset");

    if (fastUart)
    {
      //Inverter.begin(115200, SERIAL_8N1, INVERTER_RX, INVERTER_TX);
      //Inverter.updateBaudRate(115200);
      uart_set_baudrate(INVERTER_PORT, 115200);
      fastUart = false;
      fastUartAvailable = true; //retry after reboot
    }
    do {
      //c = Inverter.read();
      uart_read_bytes(INVERTER_PORT, &c, 1, UART_TIMEOUT);
    } while (c != 'S' && c != '2');

    if (c == '2') //version 2 bootloader
    {
      //Inverter.write(0xAA); //Send magic
      c = 0xAA;
      uart_write_bytes(INVERTER_PORT, &c, 1);
      //while (Inverter.read() != 'P');
      do {
        uart_read_bytes(INVERTER_PORT, &c, 1, UART_TIMEOUT);
      } while (c != 'S');
    }
    
    //Inverter.write(pages);
    uart_write_bytes(INVERTER_PORT, &pages, 1);
    //while (Inverter.read() != 'P');
    do {
      uart_read_bytes(INVERTER_PORT, &c, 1, UART_TIMEOUT);
    } while (c != 'P');
    message = "reset";
  }
  else
  {
    bool repeat = true;
    file.seek(step * PAGE_SIZE_BYTES);
    char buffer[MAX_PAGE_SIZE_BYTES];
    size_t bytesRead = file.readBytes(buffer, PAGE_SIZE_BYTES);

    while (bytesRead < PAGE_SIZE_BYTES)
      buffer[bytesRead++] = 0xff;

    uint32_t crc = crc32((uint32_t*)buffer, PAGE_SIZE_BYTES / 4, 0xffffffff);

    while (repeat)
    {
      //Inverter.write(buffer, sizeof(buffer));
      uart_write_bytes(INVERTER_PORT, buffer, PAGE_SIZE_BYTES);
      //while (!Inverter.available());
      char res;// = Inverter.read();
      while(uart_read_bytes(INVERTER_PORT, &res, 1, UART_TIMEOUT)<=0);

      if ('C' == res) {
        //Inverter.write((char*)&crc, sizeof(uint32_t));
        uart_write_bytes(INVERTER_PORT, (char*)&crc, sizeof(uint32_t));
        //while (!Inverter.available());
        //res = Inverter.read();
        while(uart_read_bytes(INVERTER_PORT, &res, 1, UART_TIMEOUT)<=0);
      }

      switch (res) {
        case 'D':
          message = "Update Done";
          repeat = false;
          fastUartAvailable = true;
          break;
        case 'E':
          //while (Inverter.read() != 'T');
          do {
            uart_read_bytes(INVERTER_PORT, uartMessBuff, 1, UART_TIMEOUT);
          } while (uartMessBuff[0] != 'T');
          break;
        case 'P':
          message = "Page write success";
          repeat = false;
          break;
        default:
        case 'T':
          break;
      }
    }
  }
  server.send(200, "text/json", "{ \"message\": \"" + message + "\", \"pages\": " + pages + " }");
  file.close();
}

static void handleWifi()
{
  bool apChanged = server.hasArg("apSSID") && server.hasArg("apPW");
  bool staChanged = server.hasArg("staSSID") && server.hasArg("staPW");
  String apSSID = server.arg("apSSID");
  String apPW = server.arg("apPW");
  String staSSID = server.arg("staSSID");
  String staPW = server.arg("staPW");

  if(!apChanged && !staChanged)
  {
    String json = "{\"apSSID\":\"" + WiFi.softAPSSID() + "\",\"staSSID\":\"" + WiFi.SSID() +
      "\",\"staIP\":\"" + WiFi.localIP().toString() + "\"}";
    server.send(200, "application/json", json);
    return;
  }

  // Acknowledge before applying anything -- for an AP change this response may
  // or may not reach the client before the radio restarts below (deferred a
  // couple of seconds to give it a chance), but the client-side UI no longer
  // depends on it: it already warned before submitting and shows its own
  // "restarting, reconnect if needed" notice regardless of whether this
  // request completes.
  server.send(200, "text/plain", "ok");

  if (apChanged)
  {
    saveApCredentials(apSSID, apPW);
    pendingApSSID = apSSID;
    pendingApPW = apPW;
    pendingApChange = true;
    pendingApChangeAtMillis = millis() + AP_CHANGE_DELAY_MS;
  }
  else if (staChanged)
  {
    WiFi.mode(WIFI_AP_STA);
    WiFi.begin(staSSID.c_str(), staPW.c_str());
  }
}

static void handleBaud()
{
  if (fastUart)
    server.send(200, "text/html", "fastUart on");
  else
    server.send(200, "text/html", "fastUart off");
}

void staCheck(){
  sta_tick.detach();
  if(!(uint32_t)WiFi.localIP()){
    WiFi.mode(WIFI_AP); //disable station mode
  }
}

void setup(void){
  DBG_OUTPUT_PORT.begin(115200);
  //Inverter.setRxBufferSize(50000);
  //Inverter.begin(115200, SERIAL_8N1, INVERTER_RX, INVERTER_TX);
  //Need to use low level Espressif IDF API instead of Serial to get high enough data rates
  uart_config_t uart_config = {
        .baud_rate = 115200,
        .data_bits = UART_DATA_8_BITS,
        .parity    = UART_PARITY_DISABLE,
        .stop_bits = UART_STOP_BITS_1,
        .flow_ctrl = UART_HW_FLOWCTRL_DISABLE};

  uart_param_config(INVERTER_PORT, &uart_config);
  uart_set_pin(INVERTER_PORT, INVERTER_TX, INVERTER_RX, UART_PIN_NO_CHANGE, UART_PIN_NO_CHANGE);
  uart_driver_install(INVERTER_PORT, SDIO_BUFFER_SIZE * 3, 0, 0, NULL, 0); //x3 allows twice card write size to buffer while writes
  delay(100);

  //RTC and SD card init happen fully in the background -- see
  //peripheralInitTask() for why setup() doesn't wait on either.
  xTaskCreate(peripheralInitTask, "periphInit", 4096, NULL, 1, NULL);

  //Start SPI Flash file system
  SPIFFS.begin();

  //WIFI INIT
  #ifdef WIFI_IS_OFF_AT_BOOT
    enableWiFiAtBootTime();
  #endif
  WiFi.mode(WIFI_AP_STA);
  //AP config doesn't survive reboot on its own (unlike STA credentials), so
  //without this, a board that has never had its AP renamed via /wifi has no
  //way back in after a power cycle. Use a previously-saved custom name/password
  //if handleWifi() has ever stored one (see saveApCredentials()); otherwise
  //fall back to a MAC-derived default so there's always a way in.
  {
    String apSSID, apPW;
    if (loadApCredentials(apSSID, apPW))
    {
      WiFi.softAP(apSSID.c_str(), apPW.c_str());
    }
    else
    {
      uint8_t mac[6];
      WiFi.macAddress(mac);
      char defaultApSSID[20];
      snprintf(defaultApSSID, sizeof(defaultApSSID), "ESP-%02X%02X%02X", mac[3], mac[4], mac[5]);
      WiFi.softAP(defaultApSSID);
    }
  }
  //WiFi.setPhyMode(WIFI_PHY_MODE_11B);
  WiFi.setSleep(false);
  WiFi.setTxPower(WIFI_POWER_19_5dBm);//25); //dbm
  WiFi.begin();
  sta_tick.attach(10, staCheck);
  
  MDNS.begin(host);

  updater.setup(&server);
  
  //SERVER INIT
  ArduinoOTA.setHostname(host);
  ArduinoOTA.begin();
  //list directory
  server.on("/list", HTTP_GET, handleFileList);
  //cache-version-resolving script index.html's data-src/data-href elements load
  server.on("/assetloader.js", HTTP_GET, handleAssetLoader);

  server.on("/rtc/now", HTTP_GET, handleRTCNow);
  server.on("/rtc/set", HTTP_POST, handleRTCSet);
  server.on("/sdcard/list", HTTP_GET, handleSdCardList);
  server.on("/sdcard/deleteAll", HTTP_GET, handleSdCardDeleteAll);

  //load editor
  server.on("/edit", HTTP_GET, [](){
    if(!handleFileRead("/edit.htm")) server.send(404, "text/plain", "FileNotFound");
  });
  //create file
  server.on("/edit", HTTP_PUT, handleFileCreate);
  //delete file
  server.on("/edit", HTTP_DELETE, handleFileDelete);
  //first callback is called after the request has ended with all parsed arguments
  //second callback handles file uploads at that location
  server.on("/edit", HTTP_POST, [](){ server.send(200, "text/plain", ""); }, handleFileUpload);

  server.on("/wifi", handleWifi);
  server.on("/cmd", handleCommand);
  server.on("/fwupdate", handleUpdate);
  server.on("/baud", handleBaud);

  //called when the url is not defined here
  //use it to load content from SPIFFS
  server.onNotFound([](){
    if(!handleFileRead(server.uri()))
    {
      server.sendHeader("Refresh", "6; url=/update");
      server.send(404, "text/plain", "FileNotFound");
    }
  });

  server.begin();

  MDNS.addService("http", "tcp", 80);
}

void binaryLoggingStart()
{
  if(createNextSDFile())
  {
    sendCommand(""); //flush out buffer in case just had power up
    delay(10);
    sendCommand("binarylogging 1"); //send start logging command to inverter
    delayMicroseconds(200);
    if (uart_readStartsWith("OK"))
    {
      uart_set_baudrate(INVERTER_PORT, 2250000);
      fastLoggingActive = true;
      DBG_OUTPUT_PORT.println("Binary logging started");
    }
    else //no response - in case it did actually switch but we missed response send the turn off command
    {
      dataFile.close();
      uart_set_baudrate(INVERTER_PORT, 2250000);
      uart_write_bytes(INVERTER_PORT, "\n", 1);
      delay(1);
      uart_write_bytes(INVERTER_PORT, "binarylogging 0", strnlen("binarylogging 0", UART_MESSBUF_SIZE));
      uart_write_bytes(INVERTER_PORT, "\n", 1);
      uart_wait_tx_done(INVERTER_PORT, UART_TIMEOUT);
      uart_set_baudrate(INVERTER_PORT, 115200);
    }
    delay(10);
    uart_flush(INVERTER_PORT);
  }
}

void binaryLoggingStop()
{
  uart_write_bytes(INVERTER_PORT, "\n", 1);
  delay(1);
  uart_write_bytes(INVERTER_PORT, "binarylogging 0", strnlen("binarylogging 0", UART_MESSBUF_SIZE));
  uart_write_bytes(INVERTER_PORT, "\n", 1);
  uart_wait_tx_done(INVERTER_PORT, UART_TIMEOUT);
  uart_set_baudrate(INVERTER_PORT, 115200);
  delay(100);
  uart_flush(INVERTER_PORT);
  //data should now have stopped so send command again and check response
  sendCommand("binarylogging 0");
  if (uart_readStartsWith("OK"))
  {
    uart_set_baudrate(INVERTER_PORT, 115200);
    fastUart = false;
    fastLoggingActive = false;
    dataFile.flush(); //make sure up to date
    dataFile.close();
    DBG_OUTPUT_PORT.println("Binary logging terminated");
  }
  else
  { //assume still logging so try again next time round
    uart_set_baudrate(INVERTER_PORT, 2250000);
  }
  delay(10);
  uart_flush(INVERTER_PORT);
}

 
void loop(void){
  // note: ArduinoOTA.handle() calls MDNS.update();
  server.handleClient();
  ArduinoOTA.handle();

  if (pendingApChange && (long)(millis() - pendingApChangeAtMillis) >= 0)
  {
    pendingApChange = false;
    WiFi.softAP(pendingApSSID.c_str(), pendingApPW.c_str());
  }

  if((WiFi.softAPgetStationNum() > 0) || (WiFi.status() == WL_CONNECTED))
  { //have connections so stop logging
    startLogAttempt=0; //restart log attempts when next disconnected
    if(fastLoggingActive) //was it active last pass
      binaryLoggingStop();
  }
  else
  { //no connections so log
    if(fastLoggingActive) //already active, just carry on writing data
    {
      int spaceAvail = SDIO_BUFFER_SIZE - indexSDIObuffer;
      int bytesRead = uart_read_bytes(INVERTER_PORT, &SDIObuffer[indexSDIObuffer], spaceAvail, UART_TIMEOUT);
      if(bytesRead > 0)
      {
        indexSDIObuffer += bytesRead;
        if(indexSDIObuffer >= SDIO_BUFFER_SIZE)
        {
          dataFile.write(SDIObuffer, SDIO_BUFFER_SIZE);
          indexSDIObuffer = 0;
          blockCountSD++;
          if(blockCountSD >= FLUSH_WRITES)
          {
            blockCountSD = 0;
            dataFile.flush();
          }
        }
      }
    }
    else //not active so start
    {
      if(haveSDCard && fastLoggingEnabled && (startLogAttempt < 3) && (millis() > LOG_DELAY_VAL))
      {
        startLogAttempt++;
        binaryLoggingStart();
      }
    }
  }
}
