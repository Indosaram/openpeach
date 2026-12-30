#include "native_module_registry.h"

#include <curl/curl.h>
#ifdef _WIN32
#include <winsock2.h>
#include <ws2tcpip.h>
#include <iphlpapi.h>
#include <windows.h>
#else
#include <arpa/inet.h>
#include <ifaddrs.h>
#include <net/if.h>
#include <netinet/in.h>
#include <sys/socket.h>
#endif

#include <algorithm>
#include <atomic>
#include <cctype>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <memory>
#include <mutex>
#include <sstream>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>

#ifdef __APPLE__
#include <CommonCrypto/CommonDigest.h>
#endif

namespace openpeach {

namespace {

std::string base64Encode(const uint8_t* data, size_t len) {
  static const char kTable[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string out;
  out.reserve(((len + 2) / 3) * 4);
  for (size_t i = 0; i < len; i += 3) {
    uint32_t v = static_cast<uint32_t>(data[i]) << 16;
    if (i + 1 < len) v |= static_cast<uint32_t>(data[i + 1]) << 8;
    if (i + 2 < len) v |= static_cast<uint32_t>(data[i + 2]);
    out.push_back(kTable[(v >> 18) & 0x3F]);
    out.push_back(kTable[(v >> 12) & 0x3F]);
    out.push_back((i + 1 < len) ? kTable[(v >> 6) & 0x3F] : '=');
    out.push_back((i + 2 < len) ? kTable[v & 0x3F] : '=');
  }
  return out;
}

std::vector<uint8_t> base64Decode(const std::string& in) {
  static const int kDec[256] = {
      -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
      -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
      -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,62,-1,-1,-1,63,
      52,53,54,55,56,57,58,59,60,61,-1,-1,-1,-1,-1,-1,
      -1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9,10,11,12,13,14,
      15,16,17,18,19,20,21,22,23,24,25,-1,-1,-1,-1,-1,
      -1,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,
      41,42,43,44,45,46,47,48,49,50,51,-1,-1,-1,-1,-1,
      -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
      -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
      -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
      -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
      -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
      -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
      -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
      -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
  };
  std::vector<uint8_t> out;
  int val = 0, valb = -8;
  for (unsigned char c : in) {
    if (kDec[c] == -1) {
      if (c == '=') break;
      continue;
    }
    val = (val << 6) + kDec[c];
    valb += 6;
    if (valb >= 0) {
      out.push_back(static_cast<uint8_t>((val >> valb) & 0xFF));
      valb -= 8;
    }
  }
  return out;
}

std::string randomUuidV4() {
  uint8_t b[16];
#ifdef __APPLE__
  arc4random_buf(b, sizeof(b));
#else
  for (int i = 0; i < 16; ++i) b[i] = static_cast<uint8_t>(std::rand() & 0xFF);
#endif
  b[6] = (b[6] & 0x0F) | 0x40;
  b[8] = (b[8] & 0x3F) | 0x80;
  char buf[40];
  std::snprintf(buf, sizeof(buf),
                "%02x%02x%02x%02x-%02x%02x-%02x%02x-%02x%02x-%02x%02x%02x%02x%02x%02x",
                b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7],
                b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]);
  return std::string(buf);
}

std::string extractOriginKey(const std::string& url) {
  auto pos = url.find("://");
  if (pos == std::string::npos) return url;
  auto slash = url.find('/', pos + 3);
  if (slash == std::string::npos) return url;
  return url.substr(0, slash);
}

std::string stripFileUriLocalPath(const std::string& uri) {
  if (uri.rfind("file://", 0) != 0) return uri;
  std::string p = uri.substr(7);
  if (p.size() >= 3 && p[0] == '/' && std::isalpha(static_cast<unsigned char>(p[1])) && p[2] == ':') {
    return p.substr(1);
  }
  return p;
}

bool isLocalFilePathUri(const std::string& uri) {
  if (uri.rfind("file://", 0) == 0) return true;
  if (!uri.empty() && uri[0] == '/') return true;
  if (uri.size() >= 3 && std::isalpha(static_cast<unsigned char>(uri[0])) && uri[1] == ':' &&
      (uri[2] == '\\' || uri[2] == '/')) {
    return true;
  }
  return false;
}

std::string cacheFileForUrl(const std::string& storageDir, const std::string& url) {
  std::error_code ec;
  std::filesystem::path base = storageDir.empty()
      ? (std::filesystem::temp_directory_path(ec) / "openpeach-image-cache")
      : (std::filesystem::path(storageDir) / "image_cache");
  std::filesystem::create_directories(base, ec);
  std::hash<std::string> h;
  std::ostringstream oss;
  oss << std::hex << h(url) << ".img";
  return (base / oss.str()).string();
}

// Parse real PNG, JPEG, GIF, or WebP dimensions from raw image bytes.
bool parseImageDimensions(const std::vector<uint8_t>& buf, int& width, int& height) {
  const size_t n = buf.size();
  // PNG: 8-byte sig + IHDR width/height at offset 16..23 (big-endian)
  if (n >= 24 && buf[0] == 0x89 && buf[1] == 'P' && buf[2] == 'N' && buf[3] == 'G') {
    width = (buf[16] << 24) | (buf[17] << 16) | (buf[18] << 8) | buf[19];
    height = (buf[20] << 24) | (buf[21] << 16) | (buf[22] << 8) | buf[23];
    return width > 0 && height > 0;
  }
  // GIF: "GIF87a" or "GIF89a", little-endian width/height at 6..9
  if (n >= 10 && buf[0] == 'G' && buf[1] == 'I' && buf[2] == 'F') {
    width = buf[6] | (buf[7] << 8);
    height = buf[8] | (buf[9] << 8);
    return width > 0 && height > 0;
  }
  // WebP: RIFF....WEBP
  if (n >= 30 && buf[0] == 'R' && buf[1] == 'I' && buf[2] == 'F' && buf[3] == 'F' &&
      buf[8] == 'W' && buf[9] == 'E' && buf[10] == 'B' && buf[11] == 'P') {
    if (buf[12] == 'V' && buf[13] == 'P' && buf[14] == '8' && buf[15] == ' ') {
      width = ((buf[26] | (buf[27] << 8)) & 0x3FFF);
      height = ((buf[28] | (buf[29] << 8)) & 0x3FFF);
      return width > 0 && height > 0;
    }
    if (buf[12] == 'V' && buf[13] == 'P' && buf[14] == '8' && buf[15] == 'L' && n >= 25) {
      uint32_t bits = buf[21] | (buf[22] << 8) | (buf[23] << 16) | (buf[24] << 24);
      width = static_cast<int>(bits & 0x3FFF) + 1;
      height = static_cast<int>((bits >> 14) & 0x3FFF) + 1;
      return width > 0 && height > 0;
    }
    if (buf[12] == 'V' && buf[13] == 'P' && buf[14] == '8' && buf[15] == 'X' && n >= 30) {
      width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
      height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
      return width > 0 && height > 0;
    }
  }
  // JPEG: scan SOF0..SOF3 / SOF5..SOF7 / SOF9..SOF11 / SOF13..SOF15 markers
  if (n >= 4 && buf[0] == 0xFF && buf[1] == 0xD8) {
    size_t i = 2;
    while (i + 9 < n) {
      if (buf[i] != 0xFF) { ++i; continue; }
      while (i < n && buf[i] == 0xFF) ++i;
      if (i >= n) break;
      uint8_t marker = buf[i++];
      if (marker == 0xD9 || marker == 0xDA) break;
      if (i + 2 > n) break;
      uint16_t segLen = static_cast<uint16_t>((buf[i] << 8) | buf[i + 1]);
      if (segLen < 2 || i + segLen > n) break;
      if ((marker >= 0xC0 && marker <= 0xC3) || (marker >= 0xC5 && marker <= 0xC7) ||
          (marker >= 0xC9 && marker <= 0xCB) || (marker >= 0xCD && marker <= 0xCF)) {
        if (segLen >= 7) {
          height = (buf[i + 3] << 8) | buf[i + 4];
          width = (buf[i + 5] << 8) | buf[i + 6];
          return width > 0 && height > 0;
        }
      }
      i += segLen;
    }
  }
  return false;
}

size_t curlWriteVec(char* ptr, size_t size, size_t nmemb, void* userdata) {
  auto* vec = static_cast<std::vector<uint8_t>*>(userdata);
  size_t total = size * nmemb;
  vec->insert(vec->end(), reinterpret_cast<uint8_t*>(ptr), reinterpret_cast<uint8_t*>(ptr) + total);
  return total;
}

struct CurlHeaderCollect {
  std::unordered_map<std::string, std::string> headers;
  std::vector<std::string> setCookies;
};

size_t curlHeaderCb(char* buffer, size_t size, size_t nitems, void* userdata) {
  auto* col = static_cast<CurlHeaderCollect*>(userdata);
  size_t total = size * nitems;
  std::string line(buffer, total);
  while (!line.empty() && (line.back() == '\r' || line.back() == '\n')) line.pop_back();
  auto colon = line.find(':');
  if (colon != std::string::npos) {
    std::string k = line.substr(0, colon);
    std::string v = line.substr(colon + 1);
    while (!v.empty() && (v.front() == ' ' || v.front() == '\t')) v.erase(v.begin());
    std::string lowerK = k;
    std::transform(lowerK.begin(), lowerK.end(), lowerK.begin(), [](unsigned char c) {
      return static_cast<char>(std::tolower(c));
    });
    if (lowerK == "set-cookie") {
      col->setCookies.push_back(v);
    }
    auto it = col->headers.find(lowerK);
    if (it != col->headers.end()) {
      it->second += ", " + v;
    } else {
      col->headers[lowerK] = v;
    }
  }
  return total;
}

void parseSetCookieIntoJar(HostState& state, const std::string& url, const std::string& setCookie) {
  auto semi = setCookie.find(';');
  std::string pair = (semi == std::string::npos) ? setCookie : setCookie.substr(0, semi);
  auto eq = pair.find('=');
  if (eq == std::string::npos) return;
  std::string name = pair.substr(0, eq);
  std::string val = pair.substr(eq + 1);
  while (!name.empty() && name.front() == ' ') name.erase(name.begin());
  while (!name.empty() && name.back() == ' ') name.pop_back();
  if (name.empty()) return;
  std::string origin = extractOriginKey(url);
  std::lock_guard<std::mutex> lk(state.cookieMutex);
  state.cookieJar[origin][name] = val;
}

bool fetchBytesSync(const std::string& uri,
                    const std::vector<std::pair<std::string, std::string>>& headers,
                    std::vector<uint8_t>& outBytes,
                    std::string& outError) {
  if (isLocalFilePathUri(uri)) {
    std::string p = stripFileUriLocalPath(uri);
    std::ifstream ifs(p, std::ios::binary | std::ios::ate);
    if (!ifs) {
      outError = "File not found: " + p;
      return false;
    }
    auto sz = ifs.tellg();
    ifs.seekg(0, std::ios::beg);
    outBytes.resize(static_cast<size_t>(sz));
    if (sz > 0) ifs.read(reinterpret_cast<char*>(outBytes.data()), sz);
    return true;
  }
  CURL* curl = curl_easy_init();
  if (!curl) {
    outError = "curl_easy_init failed";
    return false;
  }
  struct curl_slist* hdrs = nullptr;
  for (const auto& kv : headers) {
    hdrs = curl_slist_append(hdrs, (kv.first + ": " + kv.second).c_str());
  }
  curl_easy_setopt(curl, CURLOPT_URL, uri.c_str());
  curl_easy_setopt(curl, CURLOPT_FOLLOWLOCATION, 1L);
  curl_easy_setopt(curl, CURLOPT_TIMEOUT, 15L);
  curl_easy_setopt(curl, CURLOPT_CONNECTTIMEOUT, 10L);
  curl_easy_setopt(curl, CURLOPT_WRITEFUNCTION, curlWriteVec);
  curl_easy_setopt(curl, CURLOPT_WRITEDATA, &outBytes);
  if (hdrs) curl_easy_setopt(curl, CURLOPT_HTTPHEADER, hdrs);
  CURLcode res = curl_easy_perform(curl);
  long status = 0;
  curl_easy_getinfo(curl, CURLINFO_RESPONSE_CODE, &status);
  if (hdrs) curl_slist_free_all(hdrs);
  curl_easy_cleanup(curl);
  if (res != CURLE_OK) {
    outError = curl_easy_strerror(res);
    return false;
  }
  if (status >= 400) {
    outError = "HTTP " + std::to_string(status);
    return false;
  }
  return true;
}

// RFC 6455 WebSocket connection over libcurl CURLOPT_CONNECT_ONLY (supports both ws:// and wss://)
struct WsConn {
  int id = 0;
  CURL* curl = nullptr;
  std::mutex sendMutex;
  std::atomic<bool> closed{false};
  std::thread readerThread;

  ~WsConn() {
    closed.store(true);
    if (readerThread.joinable()) readerThread.detach();
    if (curl) curl_easy_cleanup(curl);
  }
};

bool curlSendAll(CURL* curl, const uint8_t* data, size_t len) {
  size_t sentTotal = 0;
  while (sentTotal < len) {
    size_t n = 0;
    CURLcode rc = curl_easy_send(curl, data + sentTotal, len - sentTotal, &n);
    if (rc == CURLE_AGAIN) {
      std::this_thread::sleep_for(std::chrono::milliseconds(5));
      continue;
    }
    if (rc != CURLE_OK) return false;
    sentTotal += n;
  }
  return true;
}

bool curlRecvExact(CURL* curl, uint8_t* buf, size_t len, std::atomic<bool>& closed, int maxIdleMs = 0) {
  size_t got = 0;
  int waitedMs = 0;
  while (got < len && !closed.load()) {
    size_t n = 0;
    CURLcode rc = curl_easy_recv(curl, buf + got, len - got, &n);
    if (rc == CURLE_AGAIN) {
      std::this_thread::sleep_for(std::chrono::milliseconds(10));
      waitedMs += 10;
      if (maxIdleMs > 0 && waitedMs >= maxIdleMs) return false;
      continue;
    }
    if (rc != CURLE_OK || n == 0) return false;
    got += n;
    waitedMs = 0;
  }
  return got == len;
}

bool sendWsFrame(WsConn& conn, uint8_t opcode, const uint8_t* payload, size_t len) {
  std::lock_guard<std::mutex> lk(conn.sendMutex);
  if (conn.closed.load() || !conn.curl) return false;
  std::vector<uint8_t> frame;
  frame.reserve(len + 14);
  frame.push_back(static_cast<uint8_t>(0x80 | (opcode & 0x0F)));
  if (len < 126) {
    frame.push_back(static_cast<uint8_t>(0x80 | len));
  } else if (len <= 0xFFFF) {
    frame.push_back(static_cast<uint8_t>(0x80 | 126));
    frame.push_back(static_cast<uint8_t>((len >> 8) & 0xFF));
    frame.push_back(static_cast<uint8_t>(len & 0xFF));
  } else {
    frame.push_back(static_cast<uint8_t>(0x80 | 127));
    for (int shift = 56; shift >= 0; shift -= 8) {
      frame.push_back(static_cast<uint8_t>((len >> shift) & 0xFF));
    }
  }
  uint8_t mask[4];
#ifdef __APPLE__
  arc4random_buf(mask, 4);
#else
  for (int i = 0; i < 4; ++i) mask[i] = static_cast<uint8_t>(std::rand() & 0xFF);
#endif
  frame.insert(frame.end(), mask, mask + 4);
  for (size_t i = 0; i < len; ++i) {
    frame.push_back(payload[i] ^ mask[i % 4]);
  }
  return curlSendAll(conn.curl, frame.data(), frame.size());
}

struct ParsedWsUrl {
  bool secure = false;
  std::string host;
  std::string hostHeader;
  std::string path;
  std::string connectUrl;
};

bool parseWsUrl(const std::string& raw, ParsedWsUrl& out) {
  std::string s = raw;
  if (s.rfind("wss://", 0) == 0) {
    out.secure = true;
    s = s.substr(6);
  } else if (s.rfind("ws://", 0) == 0) {
    out.secure = false;
    s = s.substr(5);
  } else if (s.rfind("https://", 0) == 0) {
    out.secure = true;
    s = s.substr(8);
  } else if (s.rfind("http://", 0) == 0) {
    out.secure = false;
    s = s.substr(7);
  } else {
    return false;
  }
  auto slash = s.find('/');
  if (slash == std::string::npos) {
    out.hostHeader = s;
    out.path = "/";
  } else {
    out.hostHeader = s.substr(0, slash);
    out.path = s.substr(slash);
  }
  auto colon = out.hostHeader.find(':');
  out.host = (colon == std::string::npos) ? out.hostHeader : out.hostHeader.substr(0, colon);
  out.connectUrl = (out.secure ? "https://" : "http://") + out.hostHeader + out.path;
  return !out.host.empty();
}

} // namespace

void NativeModuleRegistry::registerNetworkModules() {
  static std::once_flag curlInitFlag;
  std::call_once(curlInitFlag, []() { curl_global_init(CURL_GLOBAL_DEFAULT); });

  // 1. Networking (react-native@0.86.3 — real HTTP/HTTPS via libcurl)
  auto abortedReqs = std::make_shared<std::unordered_map<int, std::shared_ptr<std::atomic<bool>>>>();
  auto abortedMutex = std::make_shared<std::mutex>();
  auto nextReqId = std::make_shared<std::atomic<int>>(1);

  auto networking = std::make_shared<LoggedModuleHostObject>(state_, "Networking", ModuleStatus::Implemented);
  networking->addMethod("sendRequest", [this, abortedReqs, abortedMutex, nextReqId](
      jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
    std::string method = "GET";
    std::string url;
    int requestId = nextReqId->fetch_add(1);
    std::vector<std::pair<std::string, std::string>> headers;
    std::string bodyBytes;
    std::string responseType = "text";
    double timeoutMs = 30000.0;
    bool withCredentials = true;
    bool hasCallback = false;

    if (count >= 2 && args[0].isString() && args[1].isString()) {
      // Android signature: (method, url, requestId, headers, data, responseType, incrementalUpdates, timeout, withCredentials)
      method = args[0].asString(rt).utf8(rt);
      url = args[1].asString(rt).utf8(rt);
      if (count >= 3 && args[2].isNumber()) requestId = static_cast<int>(args[2].getNumber());
      if (count >= 4 && args[3].isObject()) {
        jsi::Object hObj = args[3].asObject(rt);
        if (hObj.isArray(rt)) {
          jsi::Array arr = hObj.asArray(rt);
          for (size_t i = 0; i < arr.size(rt); ++i) {
            auto item = arr.getValueAtIndex(rt, i);
            if (item.isObject() && item.asObject(rt).isArray(rt)) {
              jsi::Array pair = item.asObject(rt).asArray(rt);
              if (pair.size(rt) >= 2 && pair.getValueAtIndex(rt, 0).isString()) {
                std::string k = pair.getValueAtIndex(rt, 0).asString(rt).utf8(rt);
                std::string v = pair.getValueAtIndex(rt, 1).isString()
                    ? pair.getValueAtIndex(rt, 1).asString(rt).utf8(rt)
                    : jsValueSummary(rt, pair.getValueAtIndex(rt, 1));
                headers.emplace_back(std::move(k), std::move(v));
              }
            }
          }
        } else {
          jsi::Array names = hObj.getPropertyNames(rt);
          for (size_t i = 0; i < names.size(rt); ++i) {
            std::string k = names.getValueAtIndex(rt, i).asString(rt).utf8(rt);
            jsi::Value v = hObj.getProperty(rt, k.c_str());
            if (v.isString()) headers.emplace_back(k, v.asString(rt).utf8(rt));
          }
        }
      }
      if (count >= 5 && args[4].isObject()) {
        jsi::Object dObj = args[4].asObject(rt);
        if (dObj.hasProperty(rt, "string") && dObj.getProperty(rt, "string").isString()) {
          bodyBytes = dObj.getProperty(rt, "string").asString(rt).utf8(rt);
        } else if (dObj.hasProperty(rt, "base64") && dObj.getProperty(rt, "base64").isString()) {
          auto dec = base64Decode(dObj.getProperty(rt, "base64").asString(rt).utf8(rt));
          bodyBytes.assign(reinterpret_cast<const char*>(dec.data()), dec.size());
        } else if (dObj.hasProperty(rt, "blob") && dObj.getProperty(rt, "blob").isObject()) {
          jsi::Object b = dObj.getProperty(rt, "blob").asObject(rt);
          if (b.hasProperty(rt, "blobId") && b.getProperty(rt, "blobId").isString()) {
            std::string bid = b.getProperty(rt, "blobId").asString(rt).utf8(rt);
            size_t off = b.hasProperty(rt, "offset") && b.getProperty(rt, "offset").isNumber()
                ? static_cast<size_t>(b.getProperty(rt, "offset").getNumber()) : 0;
            size_t sz = b.hasProperty(rt, "size") && b.getProperty(rt, "size").isNumber()
                ? static_cast<size_t>(b.getProperty(rt, "size").getNumber()) : 0;
            std::lock_guard<std::mutex> lk(state_.blobMutex);
            auto bit = state_.blobStore.find(bid);
            if (bit != state_.blobStore.end() && off < bit->second.size()) {
              size_t avail = bit->second.size() - off;
              size_t take = (sz > 0 && sz < avail) ? sz : avail;
              bodyBytes.assign(reinterpret_cast<const char*>(bit->second.data() + off), take);
            }
          }
        }
      }
      if (count >= 6 && args[5].isString()) responseType = args[5].asString(rt).utf8(rt);
      if (count >= 8 && args[7].isNumber() && args[7].getNumber() > 0) timeoutMs = args[7].getNumber();
      if (count >= 9 && args[8].isBool()) withCredentials = args[8].getBool();
    } else if (count >= 1 && args[0].isObject()) {
      // iOS signature: (queryObj, callback)
      jsi::Object q = args[0].asObject(rt);
      if (q.hasProperty(rt, "method") && q.getProperty(rt, "method").isString())
        method = q.getProperty(rt, "method").asString(rt).utf8(rt);
      if (q.hasProperty(rt, "url") && q.getProperty(rt, "url").isString())
        url = q.getProperty(rt, "url").asString(rt).utf8(rt);
      if (q.hasProperty(rt, "headers") && q.getProperty(rt, "headers").isObject()) {
        jsi::Object hObj = q.getProperty(rt, "headers").asObject(rt);
        jsi::Array names = hObj.getPropertyNames(rt);
        for (size_t i = 0; i < names.size(rt); ++i) {
          std::string k = names.getValueAtIndex(rt, i).asString(rt).utf8(rt);
          jsi::Value v = hObj.getProperty(rt, k.c_str());
          if (v.isString()) headers.emplace_back(k, v.asString(rt).utf8(rt));
        }
      }
      if (q.hasProperty(rt, "data") && q.getProperty(rt, "data").isObject()) {
        jsi::Object dObj = q.getProperty(rt, "data").asObject(rt);
        if (dObj.hasProperty(rt, "string") && dObj.getProperty(rt, "string").isString()) {
          bodyBytes = dObj.getProperty(rt, "string").asString(rt).utf8(rt);
        }
      }
      if (q.hasProperty(rt, "responseType") && q.getProperty(rt, "responseType").isString())
        responseType = q.getProperty(rt, "responseType").asString(rt).utf8(rt);
      if (q.hasProperty(rt, "timeout") && q.getProperty(rt, "timeout").isNumber() && q.getProperty(rt, "timeout").getNumber() > 0)
        timeoutMs = q.getProperty(rt, "timeout").getNumber();
      if (q.hasProperty(rt, "withCredentials") && q.getProperty(rt, "withCredentials").isBool())
        withCredentials = q.getProperty(rt, "withCredentials").getBool();
      if (count >= 2 && args[1].isObject() && args[1].asObject(rt).isFunction(rt)) {
        hasCallback = true;
        args[1].asObject(rt).asFunction(rt).call(rt, jsi::Value(requestId));
      }
    }

    auto abortFlag = std::make_shared<std::atomic<bool>>(false);
    state_.registerAbortFlag(abortFlag);
    {
      std::lock_guard<std::mutex> lk(*abortedMutex);
      (*abortedReqs)[requestId] = abortFlag;
    }

    // Grab client cert if pinned for this host
    std::string clientCertPath;
    {
      std::string origin = extractOriginKey(url);
      auto it = state_.sslCertificates.find(origin);
      if (it != state_.sslCertificates.end()) clientCertPath = it->second;
    }

    HostState* st = &state_;
    state_.spawnNetworkThread([st, method, url, requestId, headers, bodyBytes, responseType, timeoutMs,
                               withCredentials, abortFlag, abortedReqs, abortedMutex, clientCertPath]() {
      CURL* curl = curl_easy_init();
      std::vector<uint8_t> respBody;
      CurlHeaderCollect hdrCol;
      long statusCode = 0;
      std::string finalUrl = url;
      std::string errMsg;
      bool timedOut = false;

      if (!curl) {
        errMsg = "curl_easy_init failed";
      } else {
        struct curl_slist* hdrs = nullptr;
        bool hasCookieHdr = false;
        for (const auto& kv : headers) {
          std::string lk = kv.first;
          std::transform(lk.begin(), lk.end(), lk.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
          if (lk == "cookie") hasCookieHdr = true;
          hdrs = curl_slist_append(hdrs, (kv.first + ": " + kv.second).c_str());
        }
        if (withCredentials && !hasCookieHdr) {
          std::string origin = extractOriginKey(url);
          std::ostringstream ck;
          {
            std::lock_guard<std::mutex> lk(st->cookieMutex);
            auto it = st->cookieJar.find(origin);
            if (it != st->cookieJar.end()) {
              bool first = true;
              for (const auto& ckv : it->second) {
                if (!first) ck << "; ";
                first = false;
                ck << ckv.first << "=" << ckv.second;
              }
            }
          }
          if (!ck.str().empty()) {
            hdrs = curl_slist_append(hdrs, ("Cookie: " + ck.str()).c_str());
          }
        }

        curl_easy_setopt(curl, CURLOPT_URL, url.c_str());
        curl_easy_setopt(curl, CURLOPT_CUSTOMREQUEST, method.c_str());
        curl_easy_setopt(curl, CURLOPT_FOLLOWLOCATION, 1L);
        curl_easy_setopt(curl, CURLOPT_NOSIGNAL, 1L);
        curl_easy_setopt(curl, CURLOPT_ACCEPT_ENCODING, "");
        long tMs = static_cast<long>(std::max(1000.0, std::min(timeoutMs, 30000.0)));
        curl_easy_setopt(curl, CURLOPT_TIMEOUT_MS, tMs);
        curl_easy_setopt(curl, CURLOPT_CONNECTTIMEOUT_MS, std::min<long>(tMs, 10000L));
        curl_easy_setopt(curl, CURLOPT_WRITEFUNCTION, curlWriteVec);
        curl_easy_setopt(curl, CURLOPT_WRITEDATA, &respBody);
        curl_easy_setopt(curl, CURLOPT_HEADERFUNCTION, curlHeaderCb);
        curl_easy_setopt(curl, CURLOPT_HEADERDATA, &hdrCol);
        curl_easy_setopt(curl, CURLOPT_NOPROGRESS, 0L);
        curl_easy_setopt(curl, CURLOPT_XFERINFOFUNCTION,
            +[](void* clientp, curl_off_t, curl_off_t, curl_off_t, curl_off_t) -> int {
              auto* flag = static_cast<std::atomic<bool>*>(clientp);
              return flag->load() ? 1 : 0;
            });
        curl_easy_setopt(curl, CURLOPT_XFERINFODATA, abortFlag.get());
        if (!clientCertPath.empty()) {
          curl_easy_setopt(curl, CURLOPT_SSLCERT, clientCertPath.c_str());
        }
        if (hdrs) curl_easy_setopt(curl, CURLOPT_HTTPHEADER, hdrs);
        if (!bodyBytes.empty() || method == "POST" || method == "PUT" || method == "PATCH") {
          curl_easy_setopt(curl, CURLOPT_POSTFIELDS, bodyBytes.data());
          curl_easy_setopt(curl, CURLOPT_POSTFIELDSIZE, static_cast<long>(bodyBytes.size()));
        }

        CURLcode rc = curl_easy_perform(curl);
        curl_easy_getinfo(curl, CURLINFO_RESPONSE_CODE, &statusCode);
        char* effUrl = nullptr;
        curl_easy_getinfo(curl, CURLINFO_EFFECTIVE_URL, &effUrl);
        if (effUrl && *effUrl) finalUrl = effUrl;

        if (rc != CURLE_OK) {
          if (rc == CURLE_OPERATION_TIMEDOUT) timedOut = true;
          errMsg = curl_easy_strerror(rc);
        }
        if (std::getenv("OPENPEACH_TRACE_NET") != nullptr) {
          std::cerr << "[Net] " << method << " " << finalUrl << " -> " << statusCode
                    << (errMsg.empty() ? "" : (" err=" + errMsg))
                    << " (" << respBody.size() << "B)\n";
        }
        if (hdrs) curl_slist_free_all(hdrs);
        curl_easy_cleanup(curl);
      }

      if (!st->shuttingDown.load() && !abortFlag->load()) {
        if (withCredentials) {
          for (const auto& sc : hdrCol.setCookies) {
            parseSetCookieIntoJar(*st, finalUrl, sc);
          }
        }
        if (errMsg.empty()) {
          // 1. didReceiveNetworkResponse: [requestId, status, headers, url]
          std::ostringstream hdrJson;
          hdrJson << "{";
          bool first = true;
          for (const auto& kv : hdrCol.headers) {
            if (!first) hdrJson << ",";
            first = false;
            hdrJson << "\"" << jsonEscape(kv.first) << "\":\"" << jsonEscape(kv.second) << "\"";
          }
          hdrJson << "}";
          std::ostringstream respEv;
          respEv << "[" << requestId << "," << statusCode << "," << hdrJson.str()
                 << ",\"" << jsonEscape(finalUrl) << "\"]";
          st->pushDeviceEvent("didReceiveNetworkResponse", respEv.str());

          // 2. didReceiveNetworkData: [requestId, data]
          std::ostringstream dataEv;
          if (responseType == "base64") {
            std::string b64 = base64Encode(respBody.data(), respBody.size());
            dataEv << "[" << requestId << ",\"" << jsonEscape(b64) << "\"]";
          } else if (responseType == "blob" && st->blobNetworkingEnabled.load()) {
            std::string blobId = randomUuidV4();
            {
              std::lock_guard<std::mutex> lk(st->blobMutex);
              st->blobStore[blobId] = respBody;
            }
            std::string ctype = hdrCol.headers.count("content-type") ? hdrCol.headers["content-type"] : "";
            dataEv << "[" << requestId << ",{\"blobId\":\"" << jsonEscape(blobId)
                   << "\",\"offset\":0,\"size\":" << respBody.size()
                   << ",\"type\":\"" << jsonEscape(ctype) << "\"}]";
          } else if (responseType == "blob") {
            // BlobModule.addNetworkingHandler() has not been called; fall back to base64
            std::string b64 = base64Encode(respBody.data(), respBody.size());
            dataEv << "[" << requestId << ",\"" << jsonEscape(b64) << "\"]";
          } else {
            std::string txt(reinterpret_cast<const char*>(respBody.data()), respBody.size());
            dataEv << "[" << requestId << ",\"" << jsonEscape(txt) << "\"]";
          }
          st->pushDeviceEvent("didReceiveNetworkData", dataEv.str());

          // 3. didCompleteNetworkResponse: [requestId, null, false]
          st->pushDeviceEvent("didCompleteNetworkResponse",
                              "[" + std::to_string(requestId) + ",null,false]");
        } else {
          st->pushDeviceEvent("didCompleteNetworkResponse",
                              "[" + std::to_string(requestId) + ",\"" + jsonEscape(errMsg) + "\"," +
                                  (timedOut ? "true" : "false") + "]");
        }
      }

      {
        std::lock_guard<std::mutex> lk(*abortedMutex);
        abortedReqs->erase(requestId);
      }
    });

    (void)hasCallback;
    return jsi::Value::undefined();
  });

  networking->addMethod("abortRequest", [abortedReqs, abortedMutex](
      jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isNumber()) {
      int id = static_cast<int>(args[0].getNumber());
      std::lock_guard<std::mutex> lk(*abortedMutex);
      auto it = abortedReqs->find(id);
      if (it != abortedReqs->end()) it->second->store(true);
    }
    return jsi::Value::undefined();
  });

  networking->addMethod("clearCookies", [this](
      jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    {
      std::lock_guard<std::mutex> lk(state_.cookieMutex);
      state_.cookieJar.clear();
    }
    if (count >= 1 && args[0].isObject() && args[0].asObject(rt).isFunction(rt)) {
      args[0].asObject(rt).asFunction(rt).call(rt, jsi::Value(true));
    }
    return jsi::Value::undefined();
  });
  networking->addEventEmitterMethods();
  registerModule("Networking", networking);

  // 2. WebSocketModule (react-native@0.86.3 — real RFC 6455 WS/WSS client over libcurl TLS/TCP)
  auto wsSockets = std::make_shared<std::unordered_map<int, std::shared_ptr<WsConn>>>();
  auto wsMutex = std::make_shared<std::mutex>();
  auto wsMod = std::make_shared<LoggedModuleHostObject>(state_, "WebSocketModule", ModuleStatus::Implemented);

  wsMod->addMethod("connect", [this, wsSockets, wsMutex](
      jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count < 4 || !args[0].isString() || !args[3].isNumber()) return jsi::Value::undefined();
    std::string url = args[0].asString(rt).utf8(rt);
    int socketId = static_cast<int>(args[3].getNumber());
    std::vector<std::string> protocols;
    if (args[1].isObject() && args[1].asObject(rt).isArray(rt)) {
      jsi::Array arr = args[1].asObject(rt).asArray(rt);
      for (size_t i = 0; i < arr.size(rt); ++i) {
        if (arr.getValueAtIndex(rt, i).isString()) {
          protocols.push_back(arr.getValueAtIndex(rt, i).asString(rt).utf8(rt));
        }
      }
    }
    std::vector<std::pair<std::string, std::string>> extraHeaders;
    if (args[2].isObject()) {
      jsi::Object opts = args[2].asObject(rt);
      if (opts.hasProperty(rt, "headers") && opts.getProperty(rt, "headers").isObject()) {
        jsi::Object hObj = opts.getProperty(rt, "headers").asObject(rt);
        jsi::Array names = hObj.getPropertyNames(rt);
        for (size_t i = 0; i < names.size(rt); ++i) {
          std::string k = names.getValueAtIndex(rt, i).asString(rt).utf8(rt);
          jsi::Value v = hObj.getProperty(rt, k.c_str());
          if (v.isString()) extraHeaders.emplace_back(k, v.asString(rt).utf8(rt));
        }
      }
    }

    auto conn = std::make_shared<WsConn>();
    conn->id = socketId;
    {
      std::lock_guard<std::mutex> lk(*wsMutex);
      (*wsSockets)[socketId] = conn;
    }

    state_.activeNetworkOps.fetch_add(1);
    HostState* st = &state_;
    conn->readerThread = std::thread([st, conn, url, protocols, extraHeaders, wsSockets, wsMutex]() {
      bool hsPending = true;
      bool isOpen = false;
      auto finishHandshake = [&]() {
        if (hsPending) {
          hsPending = false;
          st->activeNetworkOps.fetch_sub(1);
          st->asyncEventCv.notify_all();
        }
      };
      struct WsExitGuard {
        HostState* st;
        bool& hsPending;
        bool& isOpen;
        ~WsExitGuard() {
          if (hsPending) {
            hsPending = false;
            st->activeNetworkOps.fetch_sub(1);
            st->asyncEventCv.notify_all();
          }
          if (isOpen) {
            isOpen = false;
            st->openWebSockets.fetch_sub(1);
            st->asyncEventCv.notify_all();
          }
        }
      } exitGuard{st, hsPending, isOpen};

      ParsedWsUrl parsed;
      if (!parseWsUrl(url, parsed)) {
        st->pushDeviceEvent("websocketFailed",
                            "{\"id\":" + std::to_string(conn->id) + ",\"message\":\"Invalid WebSocket URL\"}");
        return;
      }
      CURL* curl = curl_easy_init();
      if (!curl) {
        st->pushDeviceEvent("websocketFailed",
                            "{\"id\":" + std::to_string(conn->id) + ",\"message\":\"curl_easy_init failed\"}");
        return;
      }
      conn->curl = curl;
      curl_easy_setopt(curl, CURLOPT_URL, parsed.connectUrl.c_str());
      curl_easy_setopt(curl, CURLOPT_HTTP_VERSION, CURL_HTTP_VERSION_1_1);
      curl_easy_setopt(curl, CURLOPT_NOSIGNAL, 1L);
      curl_easy_setopt(curl, CURLOPT_CONNECT_ONLY, 1L);
      curl_easy_setopt(curl, CURLOPT_CONNECTTIMEOUT, 10L);
      CURLcode rc = curl_easy_perform(curl);
      if (rc != CURLE_OK) {
        st->pushDeviceEvent("websocketFailed",
                            "{\"id\":" + std::to_string(conn->id) + ",\"message\":\"" +
                                jsonEscape(curl_easy_strerror(rc)) + "\"}");
        return;
      }

      uint8_t keyBytes[16];
#ifdef __APPLE__
      arc4random_buf(keyBytes, sizeof(keyBytes));
#else
      for (int i = 0; i < 16; ++i) keyBytes[i] = static_cast<uint8_t>(std::rand() & 0xFF);
#endif
      std::string wsKey = base64Encode(keyBytes, sizeof(keyBytes));
      std::ostringstream req;
      req << "GET " << parsed.path << " HTTP/1.1\r\n"
          << "Host: " << parsed.hostHeader << "\r\n"
          << "Upgrade: websocket\r\n"
          << "Connection: Upgrade\r\n"
          << "Sec-WebSocket-Key: " << wsKey << "\r\n"
          << "Sec-WebSocket-Version: 13\r\n";
      if (!protocols.empty()) {
        req << "Sec-WebSocket-Protocol: ";
        for (size_t i = 0; i < protocols.size(); ++i) {
          if (i > 0) req << ", ";
          req << protocols[i];
        }
        req << "\r\n";
      }
      for (const auto& kv : extraHeaders) {
        req << kv.first << ": " << kv.second << "\r\n";
      }
      req << "\r\n";
      std::string reqStr = req.str();
      if (!curlSendAll(curl, reinterpret_cast<const uint8_t*>(reqStr.data()), reqStr.size())) {
        st->pushDeviceEvent("websocketFailed",
                            "{\"id\":" + std::to_string(conn->id) + ",\"message\":\"Failed to send upgrade\"}");
        return;
      }

      // Read HTTP response headers up to \r\n\r\n
      std::string hdrBuf;
      while (hdrBuf.find("\r\n\r\n") == std::string::npos && hdrBuf.size() < 16384 && !conn->closed.load()) {
        uint8_t ch = 0;
        if (!curlRecvExact(curl, &ch, 1, conn->closed, 10000)) {
          st->pushDeviceEvent("websocketFailed",
                              "{\"id\":" + std::to_string(conn->id) + ",\"message\":\"Upgrade response timeout\"}");
          return;
        }
        hdrBuf.push_back(static_cast<char>(ch));
      }
      if (hdrBuf.find(" 101 ") == std::string::npos) {
        if (std::getenv("OPENPEACH_TRACE_NET") != nullptr) {
          std::cerr << "[Net:WS] " << url << " handshake failed: " << hdrBuf.substr(0, 120) << "\n";
        }
        st->pushDeviceEvent("websocketFailed",
                            "{\"id\":" + std::to_string(conn->id) + ",\"message\":\"Expected HTTP 101 Switching Protocols\"}");
        return;
      }
      if (std::getenv("OPENPEACH_TRACE_NET") != nullptr) {
        std::cerr << "[Net:WS] OPEN " << url << " id=" << conn->id << "\n";
      }
      isOpen = true;
      st->openWebSockets.fetch_add(1);
      st->pushDeviceEvent("websocketOpen",
                          "{\"id\":" + std::to_string(conn->id) + ",\"protocol\":\"\"}");
      finishHandshake();

      // Frame reader loop
      while (!conn->closed.load() && !st->shuttingDown.load()) {
        uint8_t hdr[2];
        if (!curlRecvExact(curl, hdr, 2, conn->closed)) break;
        uint8_t opcode = hdr[0] & 0x0F;
        bool masked = (hdr[1] & 0x80) != 0;
        uint64_t plen = hdr[1] & 0x7F;
        if (plen == 126) {
          uint8_t ext[2];
          if (!curlRecvExact(curl, ext, 2, conn->closed)) break;
          plen = (static_cast<uint64_t>(ext[0]) << 8) | ext[1];
        } else if (plen == 127) {
          uint8_t ext[8];
          if (!curlRecvExact(curl, ext, 8, conn->closed)) break;
          plen = 0;
          for (int i = 0; i < 8; ++i) plen = (plen << 8) | ext[i];
        }
        uint8_t maskKey[4] = {0, 0, 0, 0};
        if (masked && !curlRecvExact(curl, maskKey, 4, conn->closed)) break;
        if (plen > 16 * 1024 * 1024) break;
        std::vector<uint8_t> payload(static_cast<size_t>(plen));
        if (plen > 0 && !curlRecvExact(curl, payload.data(), static_cast<size_t>(plen), conn->closed)) break;
        if (masked) {
          for (size_t i = 0; i < payload.size(); ++i) payload[i] ^= maskKey[i % 4];
        }
        if (opcode == 0x1) {
          std::string txt(reinterpret_cast<const char*>(payload.data()), payload.size());
          if (std::getenv("OPENPEACH_TRACE_NET") != nullptr) {
            std::cerr << "[Net:WS:RECV] id=" << conn->id << " " << txt.substr(0, 180) << "\n";
          }
          st->pushDeviceEvent("websocketMessage",
                              "{\"id\":" + std::to_string(conn->id) + ",\"type\":\"text\",\"data\":\"" +
                                  jsonEscape(txt) + "\"}");
        } else if (opcode == 0x2) {
          bool asBlob = false;
          {
            std::lock_guard<std::mutex> lk(st->blobMutex);
            asBlob = (st->blobWebSocketIds.count(conn->id) > 0);
          }
          if (asBlob) {
            std::string blobId = randomUuidV4();
            {
              std::lock_guard<std::mutex> lk(st->blobMutex);
              st->blobStore[blobId] = payload;
            }
            st->pushDeviceEvent("websocketMessage",
                                "{\"id\":" + std::to_string(conn->id) +
                                    ",\"type\":\"blob\",\"data\":{\"blobId\":\"" + jsonEscape(blobId) +
                                    "\",\"offset\":0,\"size\":" + std::to_string(payload.size()) + "}}");
          } else {
            std::string b64 = base64Encode(payload.data(), payload.size());
            st->pushDeviceEvent("websocketMessage",
                                "{\"id\":" + std::to_string(conn->id) + ",\"type\":\"binary\",\"data\":\"" +
                                    jsonEscape(b64) + "\"}");
          }
        } else if (opcode == 0x9) {
          sendWsFrame(*conn, 0xA, payload.data(), payload.size());
        } else if (opcode == 0x8) {
          int closeCode = 1000;
          std::string reason;
          if (payload.size() >= 2) {
            closeCode = (payload[0] << 8) | payload[1];
            if (payload.size() > 2) {
              reason.assign(reinterpret_cast<const char*>(payload.data() + 2), payload.size() - 2);
            }
          }
          st->pushDeviceEvent("websocketClosed",
                              "{\"id\":" + std::to_string(conn->id) + ",\"code\":" + std::to_string(closeCode) +
                                  ",\"reason\":\"" + jsonEscape(reason) + "\"}");
          break;
        }
      }
      conn->closed.store(true);
      std::lock_guard<std::mutex> lk(*wsMutex);
      wsSockets->erase(conn->id);
    });
    return jsi::Value::undefined();
  });

  wsMod->addMethod("send", [wsSockets, wsMutex](
      jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 2 && args[0].isString() && args[1].isNumber()) {
      std::string msg = args[0].asString(rt).utf8(rt);
      int id = static_cast<int>(args[1].getNumber());
      std::shared_ptr<WsConn> conn;
      {
        std::lock_guard<std::mutex> lk(*wsMutex);
        auto it = wsSockets->find(id);
        if (it != wsSockets->end()) conn = it->second;
      }
      if (conn) sendWsFrame(*conn, 0x1, reinterpret_cast<const uint8_t*>(msg.data()), msg.size());
    }
    return jsi::Value::undefined();
  });

  wsMod->addMethod("sendBinary", [wsSockets, wsMutex](
      jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 2 && args[0].isString() && args[1].isNumber()) {
      auto bin = base64Decode(args[0].asString(rt).utf8(rt));
      int id = static_cast<int>(args[1].getNumber());
      std::shared_ptr<WsConn> conn;
      {
        std::lock_guard<std::mutex> lk(*wsMutex);
        auto it = wsSockets->find(id);
        if (it != wsSockets->end()) conn = it->second;
      }
      if (conn) sendWsFrame(*conn, 0x2, bin.data(), bin.size());
    }
    return jsi::Value::undefined();
  });

  wsMod->addMethod("ping", [wsSockets, wsMutex](
      jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isNumber()) {
      int id = static_cast<int>(args[0].getNumber());
      std::shared_ptr<WsConn> conn;
      {
        std::lock_guard<std::mutex> lk(*wsMutex);
        auto it = wsSockets->find(id);
        if (it != wsSockets->end()) conn = it->second;
      }
      if (conn) sendWsFrame(*conn, 0x9, nullptr, 0);
    }
    return jsi::Value::undefined();
  });

  wsMod->addMethod("close", [wsSockets, wsMutex](
      jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    int code = (count >= 1 && args[0].isNumber()) ? static_cast<int>(args[0].getNumber()) : 1000;
    std::string reason = (count >= 2 && args[1].isString()) ? args[1].asString(rt).utf8(rt) : "";
    int id = (count >= 3 && args[2].isNumber()) ? static_cast<int>(args[2].getNumber()) : 0;
    std::shared_ptr<WsConn> conn;
    {
      std::lock_guard<std::mutex> lk(*wsMutex);
      auto it = wsSockets->find(id);
      if (it != wsSockets->end()) {
        conn = it->second;
        wsSockets->erase(it);
      }
    }
    if (conn) {
      std::vector<uint8_t> payload;
      payload.push_back(static_cast<uint8_t>((code >> 8) & 0xFF));
      payload.push_back(static_cast<uint8_t>(code & 0xFF));
      payload.insert(payload.end(), reason.begin(), reason.end());
      sendWsFrame(*conn, 0x8, payload.data(), payload.size());
      conn->closed.store(true);
    }
    return jsi::Value::undefined();
  });
  wsMod->addEventEmitterMethods();
  registerModule("WebSocketModule", wsMod);

  // 3. BlobModule (react-native@0.86.3 — real in-memory byte buffer store + Networking & WebSocket binary-to-blob handlers)
  auto blobMod = std::make_shared<LoggedModuleHostObject>(state_, "BlobModule", ModuleStatus::Implemented);
  blobMod->addConstant("BLOB_URI_SCHEME", [](jsi::Runtime& rt) {
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, "content"));
  });
  blobMod->addConstant("BLOB_URI_HOST", [](jsi::Runtime&) {
    return jsi::Value::null();
  });
  blobMod->addMethod("getConstants", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    jsi::Object c(rt);
    c.setProperty(rt, "BLOB_URI_SCHEME", jsi::String::createFromUtf8(rt, "content"));
    c.setProperty(rt, "BLOB_URI_HOST", jsi::Value::null());
    return jsi::Value(rt, std::move(c));
  });
  blobMod->addMethod("createFromParts", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count < 2 || !args[0].isObject() || !args[0].asObject(rt).isArray(rt) || !args[1].isString()) {
      return jsi::Value::undefined();
    }
    jsi::Array parts = args[0].asObject(rt).asArray(rt);
    std::string blobId = args[1].asString(rt).utf8(rt);
    std::vector<uint8_t> out;
    std::lock_guard<std::mutex> lk(state_.blobMutex);
    for (size_t i = 0; i < parts.size(rt); ++i) {
      auto pv = parts.getValueAtIndex(rt, i);
      if (!pv.isObject()) continue;
      jsi::Object part = pv.asObject(rt);
      std::string type = part.hasProperty(rt, "type") && part.getProperty(rt, "type").isString()
          ? part.getProperty(rt, "type").asString(rt).utf8(rt) : "";
      if (type == "string" && part.hasProperty(rt, "data") && part.getProperty(rt, "data").isString()) {
        std::string s = part.getProperty(rt, "data").asString(rt).utf8(rt);
        out.insert(out.end(), s.begin(), s.end());
      } else if (type == "blob" && part.hasProperty(rt, "data") && part.getProperty(rt, "data").isObject()) {
        jsi::Object bd = part.getProperty(rt, "data").asObject(rt);
        std::string srcId = bd.hasProperty(rt, "blobId") && bd.getProperty(rt, "blobId").isString()
            ? bd.getProperty(rt, "blobId").asString(rt).utf8(rt) : "";
        size_t off = bd.hasProperty(rt, "offset") && bd.getProperty(rt, "offset").isNumber()
            ? static_cast<size_t>(bd.getProperty(rt, "offset").getNumber()) : 0;
        size_t sz = bd.hasProperty(rt, "size") && bd.getProperty(rt, "size").isNumber()
            ? static_cast<size_t>(bd.getProperty(rt, "size").getNumber()) : 0;
        auto it = state_.blobStore.find(srcId);
        if (it != state_.blobStore.end() && off < it->second.size()) {
          size_t take = std::min(sz > 0 ? sz : (it->second.size() - off), it->second.size() - off);
          out.insert(out.end(), it->second.begin() + static_cast<ptrdiff_t>(off),
                     it->second.begin() + static_cast<ptrdiff_t>(off + take));
        }
      }
    }
    state_.blobStore[blobId] = std::move(out);
    return jsi::Value::undefined();
  });
  blobMod->addMethod("release", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isString()) {
      std::lock_guard<std::mutex> lk(state_.blobMutex);
      state_.blobStore.erase(args[0].asString(rt).utf8(rt));
    }
    return jsi::Value::undefined();
  });
  blobMod->addMethod("addNetworkingHandler", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    state_.blobNetworkingEnabled.store(true);
    return jsi::Value::undefined();
  });
  blobMod->addMethod("addWebSocketHandler", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isNumber()) {
      int socketId = static_cast<int>(args[0].getNumber());
      std::lock_guard<std::mutex> lk(state_.blobMutex);
      state_.blobWebSocketIds.insert(socketId);
    }
    return jsi::Value::undefined();
  });
  blobMod->addMethod("removeWebSocketHandler", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isNumber()) {
      int socketId = static_cast<int>(args[0].getNumber());
      std::lock_guard<std::mutex> lk(state_.blobMutex);
      state_.blobWebSocketIds.erase(socketId);
    }
    return jsi::Value::undefined();
  });
  blobMod->addMethod("sendOverSocket", [this, wsSockets, wsMutex](
      jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 2 && args[0].isObject() && args[1].isNumber()) {
      jsi::Object bd = args[0].asObject(rt);
      int socketId = static_cast<int>(args[1].getNumber());
      std::string bid = bd.hasProperty(rt, "blobId") && bd.getProperty(rt, "blobId").isString()
          ? bd.getProperty(rt, "blobId").asString(rt).utf8(rt) : "";
      std::vector<uint8_t> bytes;
      {
        std::lock_guard<std::mutex> lk(state_.blobMutex);
        auto it = state_.blobStore.find(bid);
        if (it != state_.blobStore.end()) bytes = it->second;
      }
      std::shared_ptr<WsConn> conn;
      {
        std::lock_guard<std::mutex> lk(*wsMutex);
        auto it = wsSockets->find(socketId);
        if (it != wsSockets->end()) conn = it->second;
      }
      if (conn && !bytes.empty()) sendWsFrame(*conn, 0x2, bytes.data(), bytes.size());
    }
    return jsi::Value::undefined();
  });
  registerModule("BlobModule", blobMod);

  // 4. RNCNetInfo (@react-native-community/netinfo@12.0.1 — real macOS interface probe via getifaddrs)
  auto netInfo = std::make_shared<LoggedModuleHostObject>(state_, "RNCNetInfo", ModuleStatus::Implemented);
  netInfo->addMethod("configure", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1) state_.netInfoConfig = jsValueSummary(rt, args[0]);
    return jsi::Value::undefined();
  });
  netInfo->addMethod("getCurrentState", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    bool connected = false;
    std::string ifaceType = "none";
    std::string ipAddr;
    std::string subnet;
#ifdef _WIN32
    ULONG bufLen = 15000;
    std::vector<uint8_t> buf(bufLen);
    auto* adapters = reinterpret_cast<IP_ADAPTER_ADDRESSES*>(buf.data());
    if (GetAdaptersAddresses(AF_INET, GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST | GAA_FLAG_SKIP_DNS_SERVER,
                             nullptr, adapters, &bufLen) == ERROR_BUFFER_OVERFLOW) {
      buf.resize(bufLen);
      adapters = reinterpret_cast<IP_ADAPTER_ADDRESSES*>(buf.data());
    }
    if (GetAdaptersAddresses(AF_INET, GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST | GAA_FLAG_SKIP_DNS_SERVER,
                             nullptr, adapters, &bufLen) == NO_ERROR) {
      for (auto* aa = adapters; aa != nullptr && !connected; aa = aa->Next) {
        if (aa->OperStatus != IfOperStatusUp || aa->IfType == IF_TYPE_SOFTWARE_LOOPBACK) continue;
        for (auto* ua = aa->FirstUnicastAddress; ua != nullptr; ua = ua->Next) {
          if (!ua->Address.lpSockaddr || ua->Address.lpSockaddr->sa_family != AF_INET) continue;
          char ipBuf[INET_ADDRSTRLEN] = {};
          auto* sin = reinterpret_cast<struct sockaddr_in*>(ua->Address.lpSockaddr);
          if (inet_ntop(AF_INET, &sin->sin_addr, ipBuf, sizeof(ipBuf))) {
            std::string ip(ipBuf);
            if (ip.rfind("169.254.", 0) == 0) continue;
            connected = true;
            ipAddr = ip;
            ifaceType = (aa->IfType == IF_TYPE_IEEE80211) ? "wifi" : "ethernet";
            break;
          }
        }
      }
    }
#else
    struct ifaddrs* ifaddr = nullptr;
    if (getifaddrs(&ifaddr) == 0 && ifaddr) {
      for (struct ifaddrs* ifa = ifaddr; ifa != nullptr; ifa = ifa->ifa_next) {
        if (!ifa->ifa_addr) continue;
        unsigned int flags = ifa->ifa_flags;
        if (!(flags & IFF_UP) || !(flags & IFF_RUNNING) || (flags & IFF_LOOPBACK)) continue;
        if (ifa->ifa_addr->sa_family == AF_INET) {
          char ipBuf[INET_ADDRSTRLEN] = {};
          auto* sin = reinterpret_cast<struct sockaddr_in*>(ifa->ifa_addr);
          if (inet_ntop(AF_INET, &sin->sin_addr, ipBuf, sizeof(ipBuf))) {
            std::string ip(ipBuf);
            if (ip.rfind("169.254.", 0) == 0) continue; // ignore link-local
            connected = true;
            ipAddr = ip;
            std::string ifName = ifa->ifa_name ? ifa->ifa_name : "";
            ifaceType = (ifName == "en0" || ifName.rfind("wl", 0) == 0) ? "wifi" : "ethernet";
            if (ifa->ifa_netmask) {
              char nmBuf[INET_ADDRSTRLEN] = {};
              auto* nm = reinterpret_cast<struct sockaddr_in*>(ifa->ifa_netmask);
              if (inet_ntop(AF_INET, &nm->sin_addr, nmBuf, sizeof(nmBuf))) subnet = nmBuf;
            }
            break;
          }
        }
      }
      freeifaddrs(ifaddr);
    }
#endif
    jsi::Object st(rt);
    st.setProperty(rt, "type", jsi::String::createFromUtf8(rt, ifaceType));
    st.setProperty(rt, "isConnected", connected);
    st.setProperty(rt, "isInternetReachable", connected);
    if (connected) {
      jsi::Object details(rt);
      details.setProperty(rt, "isConnectionExpensive", false);
      if (!ipAddr.empty()) details.setProperty(rt, "ipAddress", jsi::String::createFromUtf8(rt, ipAddr));
      if (!subnet.empty()) details.setProperty(rt, "subnet", jsi::String::createFromUtf8(rt, subnet));
      st.setProperty(rt, "details", std::move(details));
    } else {
      st.setProperty(rt, "details", jsi::Value::null());
    }
    auto promise = rt.global().getPropertyAsObject(rt, "Promise");
    return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, std::move(st));
  });
  netInfo->addEventEmitterMethods();
  registerModule("RNCNetInfo", netInfo);

  // 5. RNCookieManagerAndroid / RNCookieManagerIOS (@react-native-cookies/cookies@6.2.1 — shared with Networking)
  auto buildCookieModule = [this](const std::string& modName) {
    auto mod = std::make_shared<LoggedModuleHostObject>(state_, modName, ModuleStatus::Implemented);
    mod->addMethod("get", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
      std::string url = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "";
      std::string origin = extractOriginKey(url);
      jsi::Object res(rt);
      {
        std::lock_guard<std::mutex> lk(state_.cookieMutex);
        auto it = state_.cookieJar.find(origin);
        if (it == state_.cookieJar.end()) it = state_.cookieJar.find(url);
        if (it != state_.cookieJar.end()) {
          for (const auto& kv : it->second) {
            jsi::Object c(rt);
            c.setProperty(rt, "name", jsi::String::createFromUtf8(rt, kv.first));
            c.setProperty(rt, "value", jsi::String::createFromUtf8(rt, kv.second));
            res.setProperty(rt, kv.first.c_str(), std::move(c));
          }
        }
      }
      auto promise = rt.global().getPropertyAsObject(rt, "Promise");
      return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, std::move(res));
    });
    mod->addMethod("set", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
      bool stored = false;
      if (count >= 2 && args[0].isString() && args[1].isObject()) {
        std::string origin = extractOriginKey(args[0].asString(rt).utf8(rt));
        jsi::Object cookie = args[1].asObject(rt);
        if (cookie.hasProperty(rt, "name") && cookie.hasProperty(rt, "value")) {
          std::lock_guard<std::mutex> lk(state_.cookieMutex);
          state_.cookieJar[origin][cookie.getProperty(rt, "name").asString(rt).utf8(rt)] =
              cookie.getProperty(rt, "value").asString(rt).utf8(rt);
          stored = true;
        }
      }
      auto promise = rt.global().getPropertyAsObject(rt, "Promise");
      return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::Value(stored));
    });
    mod->addMethod("setFromResponse", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
      bool ok = false;
      if (count >= 2 && args[0].isString() && args[1].isString()) {
        parseSetCookieIntoJar(state_, args[0].asString(rt).utf8(rt), args[1].asString(rt).utf8(rt));
        ok = true;
      }
      auto promise = rt.global().getPropertyAsObject(rt, "Promise");
      return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::Value(ok));
    });
    mod->addMethod("getFromResponse", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
      std::string url = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "";
      std::string origin = extractOriginKey(url);
      jsi::Object res(rt);
      {
        std::lock_guard<std::mutex> lk(state_.cookieMutex);
        auto it = state_.cookieJar.find(origin);
        if (it != state_.cookieJar.end()) {
          for (const auto& kv : it->second) {
            res.setProperty(rt, kv.first.c_str(), jsi::String::createFromUtf8(rt, kv.second));
          }
        }
      }
      auto promise = rt.global().getPropertyAsObject(rt, "Promise");
      return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, std::move(res));
    });
    mod->addMethod("getAll", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
      jsi::Object res(rt);
      {
        std::lock_guard<std::mutex> lk(state_.cookieMutex);
        for (const auto& u : state_.cookieJar) {
          for (const auto& kv : u.second) {
            jsi::Object c(rt);
            c.setProperty(rt, "name", jsi::String::createFromUtf8(rt, kv.first));
            c.setProperty(rt, "value", jsi::String::createFromUtf8(rt, kv.second));
            res.setProperty(rt, kv.first.c_str(), std::move(c));
          }
        }
      }
      auto promise = rt.global().getPropertyAsObject(rt, "Promise");
      return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, std::move(res));
    });
    mod->addMethod("clearAll", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
      {
        std::lock_guard<std::mutex> lk(state_.cookieMutex);
        state_.cookieJar.clear();
      }
      auto promise = rt.global().getPropertyAsObject(rt, "Promise");
      return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::Value(true));
    });
    mod->addMethod("clearByName", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
      bool removed = false;
      if (count >= 2 && args[0].isString() && args[1].isString()) {
        std::string origin = extractOriginKey(args[0].asString(rt).utf8(rt));
        std::lock_guard<std::mutex> lk(state_.cookieMutex);
        auto it = state_.cookieJar.find(origin);
        if (it != state_.cookieJar.end()) removed = it->second.erase(args[1].asString(rt).utf8(rt)) > 0;
      }
      auto promise = rt.global().getPropertyAsObject(rt, "Promise");
      return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::Value(removed));
    });
    mod->addMethod("removeSessionCookies", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
      bool had = false;
      {
        std::lock_guard<std::mutex> lk(state_.cookieMutex);
        had = !state_.cookieJar.empty();
        state_.cookieJar.clear();
      }
      auto promise = rt.global().getPropertyAsObject(rt, "Promise");
      return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::Value(had));
    });
    mod->addMethod("flush", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
      if (!state_.config.storageDir.empty()) {
        std::error_code ec;
        std::filesystem::create_directories(state_.config.storageDir, ec);
        std::ofstream ofs(state_.config.storageDir + "/cookies.json");
        if (ofs) {
          std::lock_guard<std::mutex> lk(state_.cookieMutex);
          ofs << "{";
          bool firstHost = true;
          for (const auto& hkv : state_.cookieJar) {
            if (!firstHost) ofs << ",";
            firstHost = false;
            ofs << "\"" << jsonEscape(hkv.first) << "\":{";
            bool firstCookie = true;
            for (const auto& ckv : hkv.second) {
              if (!firstCookie) ofs << ",";
              firstCookie = false;
              ofs << "\"" << jsonEscape(ckv.first) << "\":\"" << jsonEscape(ckv.second) << "\"";
            }
            ofs << "}";
          }
          ofs << "}";
        }
      }
      auto promise = rt.global().getPropertyAsObject(rt, "Promise");
      return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::Value::undefined());
    });
    return mod;
  };
  registerModule("RNCookieManagerAndroid", buildCookieModule("RNCookieManagerAndroid"));
  registerModule("RNCookieManagerIOS", buildCookieModule("RNCookieManagerIOS"));

  // 6. SSLPinning (Rocket.Chat NativeSSLPinningAndroidSpec — setCertificate + removeCertificate + getCertificate + pickCertificate via MacSystemBoundary)
  auto sslPinning = std::make_shared<LoggedModuleHostObject>(state_, "SSLPinning", ModuleStatus::Implemented);
  sslPinning->addMethod("getConstants", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(rt, jsi::Object(rt));
  });
  sslPinning->addMethod("setCertificate", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    auto promise = rt.global().getPropertyAsObject(rt, "Promise");
    if (count < 2 || !args[0].isString() || !args[1].isString()) {
      return promise.getPropertyAsFunction(rt, "reject").callWithThis(
          rt, promise, jsi::String::createFromUtf8(rt, "SSLPinning.setCertificate requires alias and path"));
    }
    std::string alias = args[0].asString(rt).utf8(rt);
    std::string certPath = stripFileUriLocalPath(args[1].asString(rt).utf8(rt));
    std::error_code ec;
    if (!std::filesystem::exists(certPath, ec)) {
      return promise.getPropertyAsFunction(rt, "reject").callWithThis(
          rt, promise, jsi::String::createFromUtf8(rt, "SSLPinning: certificate file not found: " + certPath));
    }
    state_.sslCertificates[alias] = certPath;
    return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::Value::undefined());
  });
  sslPinning->addMethod("getCertificate", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    auto promise = rt.global().getPropertyAsObject(rt, "Promise");
    if (count >= 1 && args[0].isString()) {
      auto it = state_.sslCertificates.find(args[0].asString(rt).utf8(rt));
      if (it != state_.sslCertificates.end()) {
        return promise.getPropertyAsFunction(rt, "resolve").callWithThis(
            rt, promise, jsi::String::createFromUtf8(rt, it->second));
      }
    }
    return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::Value::null());
  });
  sslPinning->addMethod("removeCertificate", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isString()) {
      state_.sslCertificates.erase(args[0].asString(rt).utf8(rt));
    } else {
      state_.sslCertificates.clear();
    }
    if (!state_.config.storageDir.empty()) {
      std::remove((state_.config.storageDir + "/ssl_cert.pem").c_str());
    }
    return jsi::Value::undefined();
  });
  sslPinning->addMethod("pickCertificate", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    auto promise = rt.global().getPropertyAsObject(rt, "Promise");
    if (!state_.systemBoundary) {
      state_.recordNoop("SSLPinning", "pickCertificate", "MacSystemBoundary not initialized");
      jsi::Object err(rt);
      err.setProperty(rt, "code", jsi::String::createFromUtf8(rt, "E_PICKER_UNAVAILABLE"));
      err.setProperty(rt, "message", jsi::String::createFromUtf8(rt, "System boundary not initialized"));
      return promise.getPropertyAsFunction(rt, "reject").callWithThis(rt, promise, std::move(err));
    }
    auto res = state_.systemBoundary->openFilePanel(
        "Select SSL Certificate", {"p12", "pfx", "pem", "crt", "cer"}, false, false);
    if (!res.error.empty()) {
      jsi::Object err(rt);
      err.setProperty(rt, "code", jsi::String::createFromUtf8(rt, "E_PICKER_ERROR"));
      err.setProperty(rt, "message", jsi::String::createFromUtf8(rt, res.error));
      return promise.getPropertyAsFunction(rt, "reject").callWithThis(rt, promise, std::move(err));
    }
    if (res.canceled || res.files.empty()) {
      jsi::Object err(rt);
      err.setProperty(rt, "code", jsi::String::createFromUtf8(rt, "E_PICKER_CANCELLED"));
      err.setProperty(rt, "message", jsi::String::createFromUtf8(rt, "User canceled certificate picker"));
      return promise.getPropertyAsFunction(rt, "reject").callWithThis(rt, promise, std::move(err));
    }
    return promise.getPropertyAsFunction(rt, "resolve").callWithThis(
        rt, promise, jsi::String::createFromUtf8(rt, res.files[0].path));
  });
  registerModule("SSLPinning", sslPinning);

  // 7. ImageLoader (react-native@0.86.3 — real file/HTTP fetch + PNG/JPEG/GIF/WebP dimension parser + async libcurl abortRequest)
  auto imageAborts = std::make_shared<std::unordered_map<int, std::shared_ptr<std::atomic<bool>>>>();
  auto imageAbortsMutex = std::make_shared<std::mutex>();
  auto nextImageReqId = std::make_shared<std::atomic<int>>(10000);
  auto imageLoader = std::make_shared<LoggedModuleHostObject>(state_, "ImageLoader", ModuleStatus::Implemented);
  imageLoader->addMethod("getConstants", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(rt, jsi::Object(rt));
  });
  imageLoader->addMethod("getSize", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    auto promise = rt.global().getPropertyAsObject(rt, "Promise");
    std::string uri = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "";
    std::vector<uint8_t> bytes;
    std::string err;
    int w = 0, h = 0;
    if (!fetchBytesSync(uri, {}, bytes, err) || !parseImageDimensions(bytes, w, h)) {
      std::string msg = err.empty() ? "Unable to decode image dimensions" : err;
      if (count >= 3 && args[2].isObject() && args[2].asObject(rt).isFunction(rt)) {
        args[2].asObject(rt).asFunction(rt).call(rt, jsi::String::createFromUtf8(rt, msg));
        return jsi::Value::undefined();
      }
      return promise.getPropertyAsFunction(rt, "reject").callWithThis(
          rt, promise, jsi::String::createFromUtf8(rt, msg));
    }
    if (count >= 2 && args[1].isObject() && args[1].asObject(rt).isFunction(rt)) {
      args[1].asObject(rt).asFunction(rt).call(rt, jsi::Value(w), jsi::Value(h));
      return jsi::Value::undefined();
    }
    jsi::Object res(rt);
    res.setProperty(rt, "width", w);
    res.setProperty(rt, "height", h);
    return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, std::move(res));
  });
  imageLoader->addMethod("getSizeWithHeaders", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    auto promise = rt.global().getPropertyAsObject(rt, "Promise");
    std::string uri = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "";
    std::vector<std::pair<std::string, std::string>> hdrs;
    if (count >= 2 && args[1].isObject()) {
      jsi::Object hObj = args[1].asObject(rt);
      jsi::Array names = hObj.getPropertyNames(rt);
      for (size_t i = 0; i < names.size(rt); ++i) {
        std::string k = names.getValueAtIndex(rt, i).asString(rt).utf8(rt);
        jsi::Value v = hObj.getProperty(rt, k.c_str());
        if (v.isString()) hdrs.emplace_back(k, v.asString(rt).utf8(rt));
      }
    }
    std::vector<uint8_t> bytes;
    std::string err;
    int w = 0, h = 0;
    if (!fetchBytesSync(uri, hdrs, bytes, err) || !parseImageDimensions(bytes, w, h)) {
      return promise.getPropertyAsFunction(rt, "reject").callWithThis(
          rt, promise, jsi::String::createFromUtf8(rt, err.empty() ? "Unable to decode image dimensions" : err));
    }
    jsi::Object res(rt);
    res.setProperty(rt, "width", w);
    res.setProperty(rt, "height", h);
    return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, std::move(res));
  });
  imageLoader->addMethod("prefetchImage", [this, imageAborts, imageAbortsMutex, nextImageReqId](
      jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string uri = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "";
    int reqId = (count >= 2 && args[1].isNumber())
                    ? static_cast<int>(args[1].getNumber())
                    : nextImageReqId->fetch_add(1);
    // Ensure JS-side pending promise resolver map is installed on globalThis
    if (!rt.global().hasProperty(rt, "__openpeachOnImagePrefetchDone")) {
      static const char* kInstallJs = R"JS(
        (function() {
          var pending = Object.create(null);
          globalThis.__openpeachImagePrefetchPending = pending;
          globalThis.__openpeachCreateImagePrefetchPromise = function(id) {
            return new Promise(function(resolve, reject) {
              pending[id] = { resolve: resolve, reject: reject };
            });
          };
          globalThis.__openpeachOnImagePrefetchDone = function(msg) {
            var entry = pending[msg.id];
            if (!entry) return;
            delete pending[msg.id];
            if (msg.ok) {
              entry.resolve(true);
            } else {
              entry.reject(new Error(msg.error || 'ImageLoader.prefetchImage failed'));
            }
          };
        })();
      )JS";
      rt.evaluateJavaScript(std::make_shared<jsi::StringBuffer>(kInstallJs), "openpeach://image_loader_async.js");
    }
    jsi::Function createFn = rt.global().getPropertyAsFunction(rt, "__openpeachCreateImagePrefetchPromise");
    jsi::Value prom = createFn.call(rt, jsi::Value(reqId));

    auto abortFlag = std::make_shared<std::atomic<bool>>(false);
    state_.registerAbortFlag(abortFlag);
    {
      std::lock_guard<std::mutex> lk(*imageAbortsMutex);
      (*imageAborts)[reqId] = abortFlag;
    }

    HostState* st = &state_;
    std::string storageDir = state_.config.storageDir;
    state_.spawnNetworkThread([st, uri, reqId, storageDir, abortFlag, imageAborts, imageAbortsMutex]() {
      std::vector<uint8_t> bytes;
      std::string errMsg;
      bool ok = false;

      if (isLocalFilePathUri(uri)) {
        std::string p = stripFileUriLocalPath(uri);
        std::ifstream ifs(p, std::ios::binary);
        if (!ifs) {
          errMsg = "File not found: " + p;
        } else {
          bytes.assign(std::istreambuf_iterator<char>(ifs), std::istreambuf_iterator<char>());
          ok = !abortFlag->load();
          if (!ok) errMsg = "ImageLoader request aborted";
        }
      } else {
        CURL* curl = curl_easy_init();
        if (!curl) {
          errMsg = "curl_easy_init failed";
        } else {
          curl_easy_setopt(curl, CURLOPT_URL, uri.c_str());
          curl_easy_setopt(curl, CURLOPT_FOLLOWLOCATION, 1L);
          curl_easy_setopt(curl, CURLOPT_NOSIGNAL, 1L);
          curl_easy_setopt(curl, CURLOPT_TIMEOUT_MS, 15000L);
          curl_easy_setopt(curl, CURLOPT_CONNECTTIMEOUT_MS, 10000L);
          curl_easy_setopt(curl, CURLOPT_WRITEFUNCTION, curlWriteVec);
          curl_easy_setopt(curl, CURLOPT_WRITEDATA, &bytes);
          curl_easy_setopt(curl, CURLOPT_NOPROGRESS, 0L);
          curl_easy_setopt(curl, CURLOPT_XFERINFOFUNCTION,
              +[](void* clientp, curl_off_t, curl_off_t, curl_off_t, curl_off_t) -> int {
                auto* flag = static_cast<std::atomic<bool>*>(clientp);
                return flag->load() ? 1 : 0;
              });
          curl_easy_setopt(curl, CURLOPT_XFERINFODATA, abortFlag.get());
          CURLcode rc = curl_easy_perform(curl);
          long status = 0;
          curl_easy_getinfo(curl, CURLINFO_RESPONSE_CODE, &status);
          curl_easy_cleanup(curl);
          if (abortFlag->load() || rc == CURLE_ABORTED_BY_CALLBACK) {
            errMsg = "ImageLoader request aborted";
          } else if (rc != CURLE_OK) {
            errMsg = curl_easy_strerror(rc);
          } else if (status >= 400) {
            errMsg = "HTTP " + std::to_string(status);
          } else {
            ok = true;
          }
        }
      }

      if (ok && !abortFlag->load()) {
        std::string cf = cacheFileForUrl(storageDir, uri);
        std::ofstream ofs(cf, std::ios::binary);
        ofs.write(reinterpret_cast<const char*>(bytes.data()), static_cast<std::streamsize>(bytes.size()));
      } else {
        ok = false;
        if (errMsg.empty()) errMsg = "ImageLoader request aborted";
      }

      if (!st->shuttingDown.load()) {
        std::ostringstream payload;
        payload << "{\"id\":" << reqId << ",\"ok\":" << (ok ? "true" : "false")
                << ",\"error\":\"" << jsonEscape(errMsg) << "\"}";
        st->pushDeviceEvent("__openpeachImagePrefetchDone", payload.str());
      }

      {
        std::lock_guard<std::mutex> lk(*imageAbortsMutex);
        imageAborts->erase(reqId);
      }
    });

    return prom;
  });
  imageLoader->addMethod("queryCache", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    jsi::Object res(rt);
    if (count >= 1 && args[0].isObject() && args[0].asObject(rt).isArray(rt)) {
      jsi::Array uris = args[0].asObject(rt).asArray(rt);
      for (size_t i = 0; i < uris.size(rt); ++i) {
        if (!uris.getValueAtIndex(rt, i).isString()) continue;
        std::string u = uris.getValueAtIndex(rt, i).asString(rt).utf8(rt);
        std::string cf = cacheFileForUrl(state_.config.storageDir, u);
        if (std::filesystem::exists(cf)) {
          res.setProperty(rt, u.c_str(), jsi::String::createFromUtf8(rt, "disk"));
        }
      }
    }
    auto promise = rt.global().getPropertyAsObject(rt, "Promise");
    return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, std::move(res));
  });
  imageLoader->addMethod("abortRequest", [imageAborts, imageAbortsMutex](
      jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isNumber()) {
      int reqId = static_cast<int>(args[0].getNumber());
      std::lock_guard<std::mutex> lk(*imageAbortsMutex);
      auto it = imageAborts->find(reqId);
      if (it != imageAborts->end()) it->second->store(true);
    }
    return jsi::Value::undefined();
  });
  registerModule("ImageLoader", imageLoader);

  // 8. ExpoImage (expo-image@57.0.5 — real disk + memory cache + libcurl prefetch + Image/ViewPrototypes exports)
  auto imageMemCache = std::make_shared<std::unordered_map<std::string, std::pair<int, int>>>();
  auto expoImage = std::make_shared<LoggedModuleHostObject>(state_, "ExpoImage", ModuleStatus::Implemented);
  expoImage->addConstant("__expo_module_name__", [](jsi::Runtime& rt) {
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, "ExpoImage"));
  });
  expoImage->addConstant("Image", [](jsi::Runtime& rt) {
    return jsi::Value(rt, jsi::Object(rt));
  });
  expoImage->addConstant("ViewPrototypes", [](jsi::Runtime& rt) {
    return jsi::Value(rt, jsi::Object(rt));
  });
  expoImage->addMethod("getConstants", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(rt, jsi::Object(rt));
  });
  expoImage->addMethod("getCachePathAsync", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    auto promise = rt.global().getPropertyAsObject(rt, "Promise");
    std::string key = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "";
    std::string cf = cacheFileForUrl(state_.config.storageDir, key);
    if (!key.empty() && std::filesystem::exists(cf)) {
      return promise.getPropertyAsFunction(rt, "resolve").callWithThis(
          rt, promise, jsi::String::createFromUtf8(rt, cf));
    }
    return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::Value::null());
  });
  expoImage->addMethod("prefetch", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    auto promise = rt.global().getPropertyAsObject(rt, "Promise");
    bool allOk = true;
    auto fetchOne = [&](const std::string& u) {
      std::vector<uint8_t> bytes;
      std::string err;
      if (fetchBytesSync(u, {}, bytes, err)) {
        std::string cf = cacheFileForUrl(state_.config.storageDir, u);
        std::ofstream ofs(cf, std::ios::binary);
        ofs.write(reinterpret_cast<const char*>(bytes.data()), static_cast<std::streamsize>(bytes.size()));
      } else {
        allOk = false;
      }
    };
    if (count >= 1) {
      if (args[0].isString()) {
        fetchOne(args[0].asString(rt).utf8(rt));
      } else if (args[0].isObject() && args[0].asObject(rt).isArray(rt)) {
        jsi::Array arr = args[0].asObject(rt).asArray(rt);
        for (size_t i = 0; i < arr.size(rt); ++i) {
          if (arr.getValueAtIndex(rt, i).isString()) fetchOne(arr.getValueAtIndex(rt, i).asString(rt).utf8(rt));
        }
      }
    }
    return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::Value(allOk));
  });
  expoImage->addMethod("loadAsync", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    auto promise = rt.global().getPropertyAsObject(rt, "Promise");
    std::string uri;
    if (count >= 1 && args[0].isString()) uri = args[0].asString(rt).utf8(rt);
    else if (count >= 1 && args[0].isObject() && args[0].asObject(rt).hasProperty(rt, "uri")) {
      auto v = args[0].asObject(rt).getProperty(rt, "uri");
      if (v.isString()) uri = v.asString(rt).utf8(rt);
    }
    std::vector<uint8_t> bytes;
    std::string err;
    int w = 0, h = 0;
    if (!fetchBytesSync(uri, {}, bytes, err) || !parseImageDimensions(bytes, w, h)) {
      return promise.getPropertyAsFunction(rt, "reject").callWithThis(
          rt, promise, jsi::String::createFromUtf8(rt, err.empty() ? "Unable to load image" : err));
    }
    jsi::Object img(rt);
    img.setProperty(rt, "width", w);
    img.setProperty(rt, "height", h);
    img.setProperty(rt, "scale", 1.0);
    return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, std::move(img));
  });
  expoImage->addMethod("clearMemoryCache", [imageMemCache](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    imageMemCache->clear();
    auto promise = rt.global().getPropertyAsObject(rt, "Promise");
    return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::Value(true));
  });
  expoImage->addMethod("clearDiskCache", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    std::error_code ec;
    std::filesystem::path base = state_.config.storageDir.empty()
        ? (std::filesystem::temp_directory_path(ec) / "openpeach-image-cache")
        : (std::filesystem::path(state_.config.storageDir) / "image_cache");
    std::filesystem::remove_all(base, ec);
    auto promise = rt.global().getPropertyAsObject(rt, "Promise");
    return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::Value(true));
  });
  expoImage->addEventEmitterMethods();
  registerModule("ExpoImage", expoImage);

  // 9. ExpoFetchModule (expo/fetch — real libcurl HTTP(S) NativeRequest + NativeResponse)
  auto fetchBodies = std::make_shared<std::unordered_map<int, std::vector<uint8_t>>>();
  auto fetchBodiesMutex = std::make_shared<std::mutex>();
  auto fetchAbortFlags = std::make_shared<std::unordered_map<int, std::shared_ptr<std::atomic<bool>>>>();
  auto nextFetchId = std::make_shared<std::atomic<int>>(1);

  auto expoFetch = std::make_shared<LoggedModuleHostObject>(state_, "ExpoFetchModule", ModuleStatus::Implemented);
  expoFetch->addMethod("_startNativeFetch", [this, fetchBodies, fetchBodiesMutex, fetchAbortFlags, nextFetchId](
      jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    // Args: (url, method, headersArray, bodyStrOrNull, followRedirects, withCredentials)
    if (count < 1 || !args[0].isString()) return jsi::Value(-1);
    std::string url = args[0].asString(rt).utf8(rt);
    std::string method = (count >= 2 && args[1].isString()) ? args[1].asString(rt).utf8(rt) : "GET";
    std::vector<std::pair<std::string, std::string>> reqHeaders;
    if (count >= 3 && args[2].isObject() && args[2].asObject(rt).isArray(rt)) {
      jsi::Array arr = args[2].asObject(rt).asArray(rt);
      for (size_t i = 0; i < arr.size(rt); ++i) {
        auto item = arr.getValueAtIndex(rt, i);
        if (item.isObject() && item.asObject(rt).isArray(rt)) {
          auto pair = item.asObject(rt).asArray(rt);
          if (pair.size(rt) >= 2 && pair.getValueAtIndex(rt, 0).isString() && pair.getValueAtIndex(rt, 1).isString()) {
            reqHeaders.push_back({pair.getValueAtIndex(rt, 0).asString(rt).utf8(rt),
                                  pair.getValueAtIndex(rt, 1).asString(rt).utf8(rt)});
          }
        }
      }
    }
    std::vector<uint8_t> bodyBytes;
    if (count >= 4 && args[3].isString()) {
      std::string b = args[3].asString(rt).utf8(rt);
      bodyBytes.assign(b.begin(), b.end());
    } else if (count >= 4 && args[3].isObject()) {
      auto obj = args[3].asObject(rt);
      if (obj.hasProperty(rt, "buffer") && obj.getProperty(rt, "buffer").isObject() &&
          obj.getProperty(rt, "buffer").asObject(rt).isArrayBuffer(rt)) {
        auto ab = obj.getProperty(rt, "buffer").asObject(rt).getArrayBuffer(rt);
        size_t off = obj.hasProperty(rt, "byteOffset") ? static_cast<size_t>(obj.getProperty(rt, "byteOffset").asNumber()) : 0;
        size_t len = obj.hasProperty(rt, "byteLength") ? static_cast<size_t>(obj.getProperty(rt, "byteLength").asNumber()) : ab.size(rt);
        if (off + len <= ab.size(rt)) {
          bodyBytes.assign(ab.data(rt) + off, ab.data(rt) + off + len);
        }
      }
    }
    bool followRedirects = (count >= 5 && args[4].isBool()) ? args[4].getBool() : true;
    bool withCredentials = (count >= 6 && args[5].isBool()) ? args[5].getBool() : true;

    int reqId = nextFetchId->fetch_add(1);
    auto abortFlag = std::make_shared<std::atomic<bool>>(false);
    state_.registerAbortFlag(abortFlag);
    {
      std::lock_guard<std::mutex> lk(*fetchBodiesMutex);
      (*fetchAbortFlags)[reqId] = abortFlag;
    }

    std::string cookieHeader;
    if (withCredentials) {
      std::string origin = extractOriginKey(url);
      std::ostringstream ck;
      std::lock_guard<std::mutex> lk(state_.cookieMutex);
      auto it = state_.cookieJar.find(origin);
      if (it != state_.cookieJar.end()) {
        bool first = true;
        for (const auto& ckv : it->second) {
          if (!first) ck << "; ";
          first = false;
          ck << ckv.first << "=" << ckv.second;
        }
      }
      cookieHeader = ck.str();
    }
    std::string certPath;
    {
      std::string origin = extractOriginKey(url);
      auto it = state_.sslCertificates.find(origin);
      if (it != state_.sslCertificates.end()) certPath = it->second;
    }

    HostState* st = &state_;
    state_.spawnNetworkThread([st, fetchBodies, fetchBodiesMutex, fetchAbortFlags, abortFlag, reqId,
                               url, method, reqHeaders, bodyBytes, followRedirects, withCredentials,
                               cookieHeader, certPath]() {
      std::vector<uint8_t> respBody;
      CurlHeaderCollect hdrCol;
      long statusCode = 0;
      std::string finalUrl = url;
      std::string errMsg;
      long redirectCount = 0;

      CURL* curl = curl_easy_init();
      if (!curl) {
        errMsg = "curl_easy_init failed";
      } else {
        curl_easy_setopt(curl, CURLOPT_URL, url.c_str());
        curl_easy_setopt(curl, CURLOPT_CUSTOMREQUEST, method.c_str());
        curl_easy_setopt(curl, CURLOPT_FOLLOWLOCATION, followRedirects ? 1L : 0L);
        curl_easy_setopt(curl, CURLOPT_MAXREDIRS, 10L);
        curl_easy_setopt(curl, CURLOPT_NOSIGNAL, 1L);
        curl_easy_setopt(curl, CURLOPT_ACCEPT_ENCODING, "");
        curl_easy_setopt(curl, CURLOPT_TIMEOUT_MS, 20000L);
        curl_easy_setopt(curl, CURLOPT_CONNECTTIMEOUT_MS, 10000L);
        curl_easy_setopt(curl, CURLOPT_WRITEFUNCTION, curlWriteVec);
        curl_easy_setopt(curl, CURLOPT_WRITEDATA, &respBody);
        curl_easy_setopt(curl, CURLOPT_HEADERFUNCTION, curlHeaderCb);
        curl_easy_setopt(curl, CURLOPT_HEADERDATA, &hdrCol);
        curl_easy_setopt(curl, CURLOPT_NOPROGRESS, 0L);
        auto xferAbortCb = +[](void* clientp, curl_off_t, curl_off_t, curl_off_t, curl_off_t) -> int {
          return static_cast<std::atomic<bool>*>(clientp)->load() ? 1 : 0;
        };
        curl_easy_setopt(curl, CURLOPT_XFERINFOFUNCTION, xferAbortCb);
        curl_easy_setopt(curl, CURLOPT_XFERINFODATA, abortFlag.get());
        if (!certPath.empty()) curl_easy_setopt(curl, CURLOPT_SSLCERT, certPath.c_str());

        struct curl_slist* hdrs = nullptr;
        bool hasUserAgent = false;
        bool hasCookie = false;
        for (const auto& kv : reqHeaders) {
          std::string lk = kv.first;
          std::transform(lk.begin(), lk.end(), lk.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
          if (lk == "user-agent") hasUserAgent = true;
          if (lk == "cookie") hasCookie = true;
          hdrs = curl_slist_append(hdrs, (kv.first + ": " + kv.second).c_str());
        }
        if (!hasUserAgent) {
          hdrs = curl_slist_append(hdrs, "User-Agent: RC Mobile; android 14; v4.79.0 (110273)");
        }
        if (!hasCookie && !cookieHeader.empty()) {
          hdrs = curl_slist_append(hdrs, ("Cookie: " + cookieHeader).c_str());
        }
        if (hdrs) curl_easy_setopt(curl, CURLOPT_HTTPHEADER, hdrs);
        if (!bodyBytes.empty() || method == "POST" || method == "PUT" || method == "PATCH") {
          curl_easy_setopt(curl, CURLOPT_POSTFIELDS, bodyBytes.data());
          curl_easy_setopt(curl, CURLOPT_POSTFIELDSIZE, static_cast<long>(bodyBytes.size()));
        }

        CURLcode rc = curl_easy_perform(curl);
        curl_easy_getinfo(curl, CURLINFO_RESPONSE_CODE, &statusCode);
        curl_easy_getinfo(curl, CURLINFO_REDIRECT_COUNT, &redirectCount);
        char* effUrl = nullptr;
        curl_easy_getinfo(curl, CURLINFO_EFFECTIVE_URL, &effUrl);
        if (effUrl && *effUrl) finalUrl = effUrl;
        if (rc != CURLE_OK) errMsg = curl_easy_strerror(rc);

        if (std::getenv("OPENPEACH_TRACE_NET") != nullptr) {
          std::cerr << "[Net:ExpoFetch] " << method << " " << finalUrl << " -> " << statusCode
                    << (errMsg.empty() ? "" : (" err=" + errMsg))
                    << " (" << respBody.size() << "B)\n";
        }
        if (hdrs) curl_slist_free_all(hdrs);
        curl_easy_cleanup(curl);
      }

      if (!st->shuttingDown.load() && !abortFlag->load()) {
        if (withCredentials) {
          for (const auto& sc : hdrCol.setCookies) {
            parseSetCookieIntoJar(*st, finalUrl, sc);
          }
        }
        {
          std::lock_guard<std::mutex> lk(*fetchBodiesMutex);
          (*fetchBodies)[reqId] = std::move(respBody);
        }
        std::ostringstream ev;
        ev << "{\"reqId\":" << reqId
           << ",\"status\":" << statusCode
           << ",\"statusText\":\"" << (statusCode >= 200 && statusCode < 300 ? "OK" : "") << "\""
           << ",\"url\":\"" << jsonEscape(finalUrl) << "\""
           << ",\"redirected\":" << (redirectCount > 0 ? "true" : "false")
           << ",\"error\":\"" << jsonEscape(errMsg) << "\""
           << ",\"headers\":[";
        bool first = true;
        for (const auto& kv : hdrCol.headers) {
          if (!first) ev << ",";
          first = false;
          ev << "[\"" << jsonEscape(kv.first) << "\",\"" << jsonEscape(kv.second) << "\"]";
        }
        ev << "]}";
        st->pushDeviceEvent("__openpeachExpoFetchDone", ev.str());
      }
      {
        std::lock_guard<std::mutex> lk(*fetchBodiesMutex);
        fetchAbortFlags->erase(reqId);
      }
    });

    return jsi::Value(reqId);
  });

  expoFetch->addMethod("_cancelNativeFetch", [fetchAbortFlags, fetchBodiesMutex](
      jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isNumber()) {
      int id = static_cast<int>(args[0].getNumber());
      std::lock_guard<std::mutex> lk(*fetchBodiesMutex);
      auto it = fetchAbortFlags->find(id);
      if (it != fetchAbortFlags->end()) it->second->store(true);
    }
    return jsi::Value::undefined();
  });

  expoFetch->addMethod("_takeResponseText", [fetchBodies, fetchBodiesMutex](
      jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count < 1 || !args[0].isNumber()) return jsi::Value(rt, jsi::String::createFromUtf8(rt, ""));
    int id = static_cast<int>(args[0].getNumber());
    std::vector<uint8_t> bytes;
    {
      std::lock_guard<std::mutex> lk(*fetchBodiesMutex);
      auto it = fetchBodies->find(id);
      if (it != fetchBodies->end()) {
        bytes = it->second;
      }
    }
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, bytes.data(), bytes.size()));
  });

  expoFetch->addMethod("_takeResponseBytes", [fetchBodies, fetchBodiesMutex](
      jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::vector<uint8_t> bytes;
    if (count >= 1 && args[0].isNumber()) {
      int id = static_cast<int>(args[0].getNumber());
      std::lock_guard<std::mutex> lk(*fetchBodiesMutex);
      auto it = fetchBodies->find(id);
      if (it != fetchBodies->end()) {
        bytes = it->second;
      }
    }
    auto u8Ctor = rt.global().getPropertyAsFunction(rt, "Uint8Array");
    jsi::Object u8 = u8Ctor.callAsConstructor(rt, static_cast<double>(bytes.size())).asObject(rt);
    if (!bytes.empty()) {
      auto ab = u8.getProperty(rt, "buffer").asObject(rt).getArrayBuffer(rt);
      std::memcpy(ab.data(rt), bytes.data(), bytes.size());
    }
    return jsi::Value(rt, std::move(u8));
  });

  auto ensureExpoFetchClasses = [](jsi::Runtime& rt) -> jsi::Object {
    jsi::Value cached = rt.global().getProperty(rt, "__openpeachExpoFetchClasses");
    if (cached.isObject()) return cached.asObject(rt);
    static const char* kExpoFetchJs = R"JS(
      (function() {
        var pending = {};
        globalThis.__openpeachOnExpoFetchDone = function(info) {
          var entry = pending[info.reqId];
          if (!entry) return;
          delete pending[info.reqId];
          if (info.error) {
            entry.reject(new TypeError('Network request failed: ' + info.error));
            return;
          }
          var resp = entry.response;
          resp.status = info.status;
          resp.statusText = info.statusText || '';
          resp.url = info.url || '';
          resp.headers = info.headers || [];
          resp.redirected = !!info.redirected;
          resp._reqId = info.reqId;
          entry.resolve();
        };

        function NativeResponse() {
          this.status = -1;
          this.statusText = '';
          this.url = '';
          this.headers = [];
          this.redirected = false;
          this.bodyUsed = false;
          this._reqId = -1;
          this._listeners = {};
        }
        NativeResponse.prototype.addListener = function(ev, fn) {
          if (!this._listeners[ev]) this._listeners[ev] = [];
          this._listeners[ev].push(fn);
          var self = this;
          return { remove: function() { self.removeListener(ev, fn); } };
        };
        NativeResponse.prototype.removeListener = function(ev, fn) {
          var arr = this._listeners[ev];
          if (!arr) return;
          this._listeners[ev] = arr.filter(function(x) { return x !== fn; });
        };
        NativeResponse.prototype.removeAllListeners = function(ev) {
          if (ev) delete this._listeners[ev]; else this._listeners = {};
        };
        NativeResponse.prototype.emit = function(ev) {
          var arr = this._listeners[ev];
          if (!arr) return;
          var args = Array.prototype.slice.call(arguments, 1);
          for (var i = 0; i < arr.length; i++) arr[i].apply(null, args);
        };
        NativeResponse.prototype.text = function() {
          this.bodyUsed = true;
          var mod = globalThis.expo && globalThis.expo.modules && globalThis.expo.modules.ExpoFetchModule;
          return Promise.resolve(mod ? mod._takeResponseText(this._reqId) : '');
        };
        NativeResponse.prototype.arrayBuffer = function() {
          this.bodyUsed = true;
          var mod = globalThis.expo && globalThis.expo.modules && globalThis.expo.modules.ExpoFetchModule;
          return Promise.resolve(mod ? mod._takeResponseBytes(this._reqId) : new Uint8Array(0));
        };
        NativeResponse.prototype.startStreaming = function() {
          var self = this;
          this.bodyUsed = true;
          var mod = globalThis.expo && globalThis.expo.modules && globalThis.expo.modules.ExpoFetchModule;
          var bytes = mod ? mod._takeResponseBytes(this._reqId) : new Uint8Array(0);
          return Promise.resolve().then(function() {
            if (bytes && bytes.byteLength > 0) {
              self.emit('didReceiveResponseData', bytes);
            }
            self.emit('didComplete');
            self.emit('readyForJSFinalization');
            return null;
          });
        };
        NativeResponse.prototype.cancelStreaming = function() {};

        function NativeRequest(response) {
          this._response = response;
          this._reqId = -1;
        }
        NativeRequest.prototype.start = function(url, requestInit, requestBody) {
          var self = this;
          var mod = globalThis.expo && globalThis.expo.modules && globalThis.expo.modules.ExpoFetchModule;
          var init = requestInit || {};
          var method = init.method || 'GET';
          var headers = init.headers || [];
          var followRedirects = init.redirect !== 'manual';
          var withCredentials = init.credentials !== 'omit';
          return new Promise(function(resolve, reject) {
            var reqId = mod._startNativeFetch(String(url), String(method), headers, requestBody || null, followRedirects, withCredentials);
            self._reqId = reqId;
            pending[reqId] = { response: self._response, resolve: resolve, reject: reject };
          });
        };
        NativeRequest.prototype.cancel = function() {
          var mod = globalThis.expo && globalThis.expo.modules && globalThis.expo.modules.ExpoFetchModule;
          if (mod && this._reqId >= 0) mod._cancelNativeFetch(this._reqId);
        };

        var out = { NativeResponse: NativeResponse, NativeRequest: NativeRequest };
        globalThis.__openpeachExpoFetchClasses = out;
        return out;
      })();
    )JS";
    return rt.evaluateJavaScript(
        std::make_shared<jsi::StringBuffer>(kExpoFetchJs),
        "openpeach://expo_fetch_bootstrap.js").asObject(rt);
  };

  expoFetch->addConstant("NativeResponse", [ensureExpoFetchClasses](jsi::Runtime& rt) {
    return ensureExpoFetchClasses(rt).getProperty(rt, "NativeResponse");
  });
  expoFetch->addConstant("NativeRequest", [ensureExpoFetchClasses](jsi::Runtime& rt) {
    return ensureExpoFetchClasses(rt).getProperty(rt, "NativeRequest");
  });
  expoFetch->addEventEmitterMethods();
  registerModule("ExpoFetchModule", expoFetch);
}

} // namespace openpeach
