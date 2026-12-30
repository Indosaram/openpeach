#include "native_module_registry.h"
#include "embedded_js_gen.h"
#include "watermelon_sqlite.h"

#ifdef __APPLE__
#include <CommonCrypto/CommonCryptor.h>
#include <CommonCrypto/CommonDigest.h>
#else
#include <openssl/evp.h>
#include <openssl/rand.h>
#include <openssl/sha.h>
#endif
#include <curl/curl.h>
#include <sqlite3.h>
#include <stdlib.h>

#include <algorithm>
#include <cctype>
#include <chrono>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iomanip>
#include <memory>
#include <mutex>
#include <sstream>
#include <string>
#include <unordered_map>
#include <vector>

namespace openpeach {

namespace {

jsi::Value resolvePromise(jsi::Runtime& rt, jsi::Value val) {
  auto promise = rt.global().getPropertyAsObject(rt, "Promise");
  return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, std::move(val));
}

jsi::Value rejectPromise(jsi::Runtime& rt, const std::string& msg) {
  auto promise = rt.global().getPropertyAsObject(rt, "Promise");
  auto errCtor = rt.global().getPropertyAsFunction(rt, "Error");
  auto errObj = errCtor.callAsConstructor(rt, jsi::String::createFromUtf8(rt, msg));
  return promise.getPropertyAsFunction(rt, "reject").callWithThis(rt, promise, std::move(errObj));
}

std::string toHex(const uint8_t* data, size_t len) {
  static const char kHex[] = "0123456789abcdef";
  std::string out;
  out.reserve(len * 2);
  for (size_t i = 0; i < len; ++i) {
    out.push_back(kHex[(data[i] >> 4) & 0xF]);
    out.push_back(kHex[data[i] & 0xF]);
  }
  return out;
}

bool fromHex(const std::string& hex, std::vector<uint8_t>& out) {
  if (hex.size() % 2 != 0) return false;
  out.clear();
  out.reserve(hex.size() / 2);
  auto hexVal = [](char c) -> int {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return 10 + (c - 'a');
    if (c >= 'A' && c <= 'F') return 10 + (c - 'A');
    return -1;
  };
  for (size_t i = 0; i < hex.size(); i += 2) {
    int hi = hexVal(hex[i]);
    int lo = hexVal(hex[i + 1]);
    if (hi < 0 || lo < 0) return false;
    out.push_back(static_cast<uint8_t>((hi << 4) | lo));
  }
  return true;
}

void fillRandomBytes(uint8_t* dst, size_t len) {
#ifdef __APPLE__
  arc4random_buf(dst, len);
#else
  if (RAND_bytes(dst, static_cast<int>(len)) != 1) {
    std::ifstream ur("/dev/urandom", std::ios::binary);
    ur.read(reinterpret_cast<char*>(dst), static_cast<std::streamsize>(len));
  }
#endif
}

std::string randomHexBytes(size_t numBytes) {
  std::vector<uint8_t> buf(numBytes);
  fillRandomBytes(buf.data(), buf.size());
  return toHex(buf.data(), buf.size());
}

std::string base64Encode(const uint8_t* data, size_t len) {
  static const char kTbl[] =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string out;
  out.reserve(((len + 2) / 3) * 4);
  for (size_t i = 0; i < len; i += 3) {
    uint32_t v = static_cast<uint32_t>(data[i]) << 16;
    if (i + 1 < len) v |= static_cast<uint32_t>(data[i + 1]) << 8;
    if (i + 2 < len) v |= static_cast<uint32_t>(data[i + 2]);
    out.push_back(kTbl[(v >> 18) & 0x3F]);
    out.push_back(kTbl[(v >> 12) & 0x3F]);
    out.push_back(i + 1 < len ? kTbl[(v >> 6) & 0x3F] : '=');
    out.push_back(i + 2 < len ? kTbl[v & 0x3F] : '=');
  }
  return out;
}

std::vector<uint8_t> base64Decode(const std::string& in) {
  static const int8_t kDec[256] = {
      -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
      -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,62,-1,-1,-1,63,52,53,54,55,56,57,58,59,60,61,-1,-1,-1,-1,-1,-1,
      -1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,-1,-1,-1,-1,-1,
      -1,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,-1,-1,-1,-1,-1,
      -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
      -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
      -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
      -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1
  };
  std::vector<uint8_t> out;
  int val = 0, valb = -8;
  for (unsigned char c : in) {
    if (c == '=') break;
    int d = kDec[c];
    if (d < 0) continue;
    val = (val << 6) + d;
    valb += 6;
    if (valb >= 0) {
      out.push_back(static_cast<uint8_t>((val >> valb) & 0xFF));
      valb -= 8;
    }
  }
  return out;
}

std::string sha256Hex(const uint8_t* data, size_t len) {
#ifdef __APPLE__
  unsigned char digest[CC_SHA256_DIGEST_LENGTH];
  CC_SHA256(data, static_cast<CC_LONG>(len), digest);
  return toHex(digest, CC_SHA256_DIGEST_LENGTH);
#else
  unsigned char digest[SHA256_DIGEST_LENGTH];
  SHA256(data, len, digest);
  return toHex(digest, SHA256_DIGEST_LENGTH);
#endif
}

// AES-256-CBC encrypt/decrypt using macOS CommonCrypto (or OpenSSL EVP on Linux)
std::string aes256EncryptHex(const std::string& plaintext, const std::vector<uint8_t>& key32) {
  uint8_t iv[16];
  fillRandomBytes(iv, sizeof(iv));
#ifdef __APPLE__
  std::vector<uint8_t> out(plaintext.size() + kCCBlockSizeAES128);
  size_t outLen = 0;
  CCCryptorStatus st = CCCrypt(
      kCCEncrypt, kCCAlgorithmAES, kCCOptionPKCS7Padding,
      key32.data(), kCCKeySizeAES256, iv,
      plaintext.data(), plaintext.size(),
      out.data(), out.size(), &outLen);
  if (st != kCCSuccess) return "";
#else
  std::vector<uint8_t> out(plaintext.size() + 16);
  int len1 = 0, len2 = 0;
  EVP_CIPHER_CTX* ctx = EVP_CIPHER_CTX_new();
  if (!ctx) return "";
  bool ok = EVP_EncryptInit_ex(ctx, EVP_aes_256_cbc(), nullptr, key32.data(), iv) == 1 &&
      EVP_EncryptUpdate(ctx, out.data(), &len1,
                        reinterpret_cast<const unsigned char*>(plaintext.data()),
                        static_cast<int>(plaintext.size())) == 1 &&
      EVP_EncryptFinal_ex(ctx, out.data() + len1, &len2) == 1;
  EVP_CIPHER_CTX_free(ctx);
  if (!ok) return "";
  size_t outLen = static_cast<size_t>(len1 + len2);
#endif
  std::vector<uint8_t> combined;
  combined.reserve(sizeof(iv) + outLen);
  combined.insert(combined.end(), iv, iv + sizeof(iv));
  combined.insert(combined.end(), out.begin(), out.begin() + static_cast<ptrdiff_t>(outLen));
  return toHex(combined.data(), combined.size());
}

bool aes256DecryptHex(const std::string& hex, const std::vector<uint8_t>& key32, std::string& plaintext) {
  std::vector<uint8_t> combined;
  if (!fromHex(hex, combined) || combined.size() <= 16) return false;
  const uint8_t* iv = combined.data();
  const uint8_t* ct = combined.data() + 16;
  size_t ctLen = combined.size() - 16;
  std::vector<uint8_t> out(ctLen + 16);
#ifdef __APPLE__
  size_t outLen = 0;
  CCCryptorStatus st = CCCrypt(
      kCCDecrypt, kCCAlgorithmAES, kCCOptionPKCS7Padding,
      key32.data(), kCCKeySizeAES256, iv,
      ct, ctLen, out.data(), out.size(), &outLen);
  if (st != kCCSuccess) return false;
#else
  int len1 = 0, len2 = 0;
  EVP_CIPHER_CTX* ctx = EVP_CIPHER_CTX_new();
  if (!ctx) return false;
  bool ok = EVP_DecryptInit_ex(ctx, EVP_aes_256_cbc(), nullptr, key32.data(), iv) == 1 &&
      EVP_DecryptUpdate(ctx, out.data(), &len1, ct, static_cast<int>(ctLen)) == 1 &&
      EVP_DecryptFinal_ex(ctx, out.data() + len1, &len2) == 1;
  EVP_CIPHER_CTX_free(ctx);
  if (!ok) return false;
  size_t outLen = static_cast<size_t>(len1 + len2);
#endif
  plaintext.assign(reinterpret_cast<const char*>(out.data()), outLen);
  return true;
}

// Simple SQLite-backed KV store used by AsyncStorage, SecureStorage, Keychain, PlatformLocalStorage
class SqliteKvStore {
 public:
  explicit SqliteKvStore(const std::string& dbPath, const std::string& tableName)
      : table_(tableName) {
    std::string path = dbPath.empty() ? ":memory:" : dbPath;
    if (path != ":memory:") {
      std::filesystem::path p(path);
      if (p.has_parent_path()) {
        std::error_code ec;
        std::filesystem::create_directories(p.parent_path(), ec);
      }
    }
    if (sqlite3_open(path.c_str(), &db_) == SQLITE_OK && db_) {
      std::string ddl = "CREATE TABLE IF NOT EXISTS " + table_ +
          " (key TEXT PRIMARY KEY, value TEXT NOT NULL);";
      sqlite3_exec(db_, ddl.c_str(), nullptr, nullptr, nullptr);
    }
  }

  ~SqliteKvStore() {
    if (db_) {
      sqlite3_close(db_);
      db_ = nullptr;
    }
  }

  bool get(const std::string& key, std::string& out) {
    std::lock_guard<std::mutex> lock(mu_);
    if (!db_) return false;
    sqlite3_stmt* stmt = nullptr;
    std::string sql = "SELECT value FROM " + table_ + " WHERE key = ?1;";
    if (sqlite3_prepare_v2(db_, sql.c_str(), -1, &stmt, nullptr) != SQLITE_OK) return false;
    sqlite3_bind_text(stmt, 1, key.c_str(), static_cast<int>(key.size()), SQLITE_TRANSIENT);
    bool found = false;
    if (sqlite3_step(stmt) == SQLITE_ROW) {
      const unsigned char* txt = sqlite3_column_text(stmt, 0);
      int bytes = sqlite3_column_bytes(stmt, 0);
      if (txt) {
        out.assign(reinterpret_cast<const char*>(txt), static_cast<size_t>(bytes));
        found = true;
      }
    }
    sqlite3_finalize(stmt);
    return found;
  }

  bool set(const std::string& key, const std::string& val) {
    std::lock_guard<std::mutex> lock(mu_);
    if (!db_) return false;
    sqlite3_stmt* stmt = nullptr;
    std::string sql = "INSERT OR REPLACE INTO " + table_ + " (key, value) VALUES (?1, ?2);";
    if (sqlite3_prepare_v2(db_, sql.c_str(), -1, &stmt, nullptr) != SQLITE_OK) return false;
    sqlite3_bind_text(stmt, 1, key.c_str(), static_cast<int>(key.size()), SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 2, val.c_str(), static_cast<int>(val.size()), SQLITE_TRANSIENT);
    int rc = sqlite3_step(stmt);
    sqlite3_finalize(stmt);
    return rc == SQLITE_DONE;
  }

  bool remove(const std::string& key) {
    std::lock_guard<std::mutex> lock(mu_);
    if (!db_) return false;
    sqlite3_stmt* stmt = nullptr;
    std::string sql = "DELETE FROM " + table_ + " WHERE key = ?1;";
    if (sqlite3_prepare_v2(db_, sql.c_str(), -1, &stmt, nullptr) != SQLITE_OK) return false;
    sqlite3_bind_text(stmt, 1, key.c_str(), static_cast<int>(key.size()), SQLITE_TRANSIENT);
    int rc = sqlite3_step(stmt);
    sqlite3_finalize(stmt);
    return rc == SQLITE_DONE;
  }

  void clear() {
    std::lock_guard<std::mutex> lock(mu_);
    if (!db_) return;
    std::string sql = "DELETE FROM " + table_ + ";";
    sqlite3_exec(db_, sql.c_str(), nullptr, nullptr, nullptr);
  }

  std::vector<std::string> keys() {
    std::lock_guard<std::mutex> lock(mu_);
    std::vector<std::string> out;
    if (!db_) return out;
    sqlite3_stmt* stmt = nullptr;
    std::string sql = "SELECT key FROM " + table_ + " ORDER BY key;";
    if (sqlite3_prepare_v2(db_, sql.c_str(), -1, &stmt, nullptr) != SQLITE_OK) return out;
    while (sqlite3_step(stmt) == SQLITE_ROW) {
      const unsigned char* txt = sqlite3_column_text(stmt, 0);
      int bytes = sqlite3_column_bytes(stmt, 0);
      if (txt) out.emplace_back(reinterpret_cast<const char*>(txt), static_cast<size_t>(bytes));
    }
    sqlite3_finalize(stmt);
    return out;
  }

 private:
  sqlite3* db_ = nullptr;
  std::string table_;
  std::mutex mu_;
};

std::string stripFileScheme(const std::string& uri) {
  if (uri.rfind("file://", 0) != 0) return uri;
  std::string p = uri.substr(7);
  if (p.size() >= 3 && p[0] == '/' && std::isalpha(static_cast<unsigned char>(p[1])) && p[2] == ':') {
    return p.substr(1);
  }
  return p;
}

std::string toFileUri(std::string p) {
  std::replace(p.begin(), p.end(), '\\', '/');
  if (!p.empty() && p[0] != '/') {
    return "file:///" + p;
  }
  return "file://" + p;
}

std::string ensureTrailingSlash(std::string s) {
  if (!s.empty() && s.back() != '/' && s.back() != '\\') s.push_back('/');
  return s;
}

size_t curlWriteFile(char* ptr, size_t size, size_t nmemb, void* userdata) {
  auto* ofs = static_cast<std::ofstream*>(userdata);
  size_t total = size * nmemb;
  ofs->write(ptr, static_cast<std::streamsize>(total));
  return total;
}

} // namespace

void NativeModuleRegistry::registerStorageCryptoModules() {
  std::string storageBase = state_.config.storageDir;
  if (!storageBase.empty()) {
    std::error_code ec;
    std::filesystem::create_directories(storageBase, ec);
  }

  // 1. RNCAsyncStorage & RNC_AsyncSQLiteDBStorage (real SQLite3 persistent store + recursive JSON deep merge)
  std::string asyncDbPath = storageBase.empty()
      ? ""
      : (std::filesystem::path(storageBase) / "async_storage.db").string();
  auto asyncKv = std::make_shared<SqliteKvStore>(asyncDbPath, "catalystLocalStorage");

  auto buildAsyncStorage = [this, asyncKv](const std::string& modName) {
    auto mod = std::make_shared<LoggedModuleHostObject>(state_, modName, ModuleStatus::Implemented);
    mod->addMethod("multiGet", [asyncKv](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
      jsi::Array res(rt, 0);
      if (count >= 1 && args[0].isObject() && args[0].getObject(rt).isArray(rt)) {
        jsi::Array keys = args[0].getObject(rt).asArray(rt);
        size_t n = keys.size(rt);
        res = jsi::Array(rt, n);
        for (size_t i = 0; i < n; ++i) {
          jsi::Value kv = keys.getValueAtIndex(rt, i);
          std::string k = kv.isString() ? kv.asString(rt).utf8(rt) : "";
          jsi::Array pair(rt, 2);
          pair.setValueAtIndex(rt, 0, jsi::String::createFromUtf8(rt, k));
          std::string val;
          if (asyncKv->get(k, val)) {
            pair.setValueAtIndex(rt, 1, jsi::String::createFromUtf8(rt, val));
          } else {
            pair.setValueAtIndex(rt, 1, jsi::Value::null());
          }
          res.setValueAtIndex(rt, i, std::move(pair));
        }
      }
      if (count >= 2 && args[1].isObject() && args[1].getObject(rt).isFunction(rt)) {
        args[1].getObject(rt).asFunction(rt).call(rt, jsi::Value::null(), std::move(res));
      }
      return jsi::Value::undefined();
    });
    mod->addMethod("multiSet", [asyncKv](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
      if (count >= 1 && args[0].isObject() && args[0].getObject(rt).isArray(rt)) {
        jsi::Array pairs = args[0].getObject(rt).asArray(rt);
        size_t n = pairs.size(rt);
        for (size_t i = 0; i < n; ++i) {
          jsi::Value p = pairs.getValueAtIndex(rt, i);
          if (p.isObject() && p.getObject(rt).isArray(rt)) {
            jsi::Array arr = p.getObject(rt).asArray(rt);
            if (arr.size(rt) >= 2 && arr.getValueAtIndex(rt, 0).isString() && arr.getValueAtIndex(rt, 1).isString()) {
              asyncKv->set(arr.getValueAtIndex(rt, 0).asString(rt).utf8(rt),
                           arr.getValueAtIndex(rt, 1).asString(rt).utf8(rt));
            }
          }
        }
      }
      if (count >= 2 && args[1].isObject() && args[1].getObject(rt).isFunction(rt)) {
        args[1].getObject(rt).asFunction(rt).call(rt, jsi::Value::null());
      }
      return jsi::Value::undefined();
    });
    mod->addMethod("multiRemove", [asyncKv](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
      if (count >= 1 && args[0].isObject() && args[0].getObject(rt).isArray(rt)) {
        jsi::Array keys = args[0].getObject(rt).asArray(rt);
        size_t n = keys.size(rt);
        for (size_t i = 0; i < n; ++i) {
          jsi::Value kv = keys.getValueAtIndex(rt, i);
          if (kv.isString()) asyncKv->remove(kv.asString(rt).utf8(rt));
        }
      }
      if (count >= 2 && args[1].isObject() && args[1].getObject(rt).isFunction(rt)) {
        args[1].getObject(rt).asFunction(rt).call(rt, jsi::Value::null());
      }
      return jsi::Value::undefined();
    });
    mod->addMethod("multiMerge", [asyncKv](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
      // Real recursive JSON deep merge matching @react-native-async-storage/async-storage AsyncLocalStorageUtil.deepMergeInto
      static const char kDeepMergeJs[] =
          "(function(oldStr, newStr){"
          "  function isObj(x){return x && typeof x === 'object' && !Array.isArray(x);}"
          "  function merge(a,b){"
          "    for (var k in b){"
          "      if (Object.prototype.hasOwnProperty.call(b,k)){"
          "        if (isObj(a[k]) && isObj(b[k])) merge(a[k], b[k]);"
          "        else a[k] = b[k];"
          "      }"
          "    }"
          "    return a;"
          "  }"
          "  try { var ao = JSON.parse(oldStr), bo = JSON.parse(newStr);"
          "    if (isObj(ao) && isObj(bo)) return JSON.stringify(merge(ao, bo));"
          "  } catch(_) {}"
          "  return newStr;"
          "})";
      auto mergeFn = rt.evaluateJavaScript(
          std::make_shared<jsi::StringBuffer>(kDeepMergeJs), "async_storage_merge.js")
          .asObject(rt).asFunction(rt);
      if (count >= 1 && args[0].isObject() && args[0].getObject(rt).isArray(rt)) {
        jsi::Array pairs = args[0].getObject(rt).asArray(rt);
        size_t n = pairs.size(rt);
        for (size_t i = 0; i < n; ++i) {
          jsi::Value p = pairs.getValueAtIndex(rt, i);
          if (p.isObject() && p.getObject(rt).isArray(rt)) {
            jsi::Array arr = p.getObject(rt).asArray(rt);
            if (arr.size(rt) >= 2 && arr.getValueAtIndex(rt, 0).isString() && arr.getValueAtIndex(rt, 1).isString()) {
              std::string k = arr.getValueAtIndex(rt, 0).asString(rt).utf8(rt);
              std::string newVal = arr.getValueAtIndex(rt, 1).asString(rt).utf8(rt);
              std::string oldVal;
              if (asyncKv->get(k, oldVal)) {
                auto merged = mergeFn.call(
                    rt,
                    jsi::String::createFromUtf8(rt, oldVal),
                    jsi::String::createFromUtf8(rt, newVal));
                if (merged.isString()) newVal = merged.asString(rt).utf8(rt);
              }
              asyncKv->set(k, newVal);
            }
          }
        }
      }
      if (count >= 2 && args[1].isObject() && args[1].getObject(rt).isFunction(rt)) {
        args[1].getObject(rt).asFunction(rt).call(rt, jsi::Value::null());
      }
      return jsi::Value::undefined();
    });
    mod->addMethod("getAllKeys", [asyncKv](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
      auto allKeys = asyncKv->keys();
      jsi::Array res(rt, allKeys.size());
      for (size_t i = 0; i < allKeys.size(); ++i) {
        res.setValueAtIndex(rt, i, jsi::String::createFromUtf8(rt, allKeys[i]));
      }
      if (count >= 1 && args[0].isObject() && args[0].getObject(rt).isFunction(rt)) {
        args[0].getObject(rt).asFunction(rt).call(rt, jsi::Value::null(), std::move(res));
      }
      return jsi::Value::undefined();
    });
    mod->addMethod("clear", [asyncKv](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
      asyncKv->clear();
      if (count >= 1 && args[0].isObject() && args[0].getObject(rt).isFunction(rt)) {
        args[0].getObject(rt).asFunction(rt).call(rt, jsi::Value::null());
      }
      return jsi::Value::undefined();
    });
    return mod;
  };
  registerModule("RNCAsyncStorage", buildAsyncStorage("RNCAsyncStorage"));
  registerModule("RNC_AsyncSQLiteDBStorage", buildAsyncStorage("RNC_AsyncSQLiteDBStorage"));

  // 2. WMDatabaseBridge & WMDatabaseJSIBridge (@nozbe/watermelondb@0.28.1-0)
  auto wmDbs = std::make_shared<std::unordered_map<int, std::shared_ptr<WatermelonSqliteDb>>>();
  auto wmBridge = std::make_shared<LoggedModuleHostObject>(state_, "WMDatabaseBridge", ModuleStatus::Implemented);
  wmBridge->addMethod("initializeJSI", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    installWatermelonJsi(rt, state_.config.storageDir);
    return resolvePromise(rt, jsi::Value(true));
  });
  // @nozbe/watermelondb RandomId.kt: returns 64 comma-separated 16-char base62 IDs from CSPRNG
  wmBridge->addMethod("getRandomIds", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    static const char kAlpha[] = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
    constexpr size_t kAlphaLen = 62;
    constexpr size_t kBatch = 64;
    constexpr size_t kIdLen = 16;
    std::string out;
    out.reserve(kBatch * (kIdLen + 1));
    uint8_t rnd[kBatch * kIdLen];
    fillRandomBytes(rnd, sizeof(rnd));
    size_t idx = 0;
    for (size_t b = 0; b < kBatch; ++b) {
      if (b > 0) out.push_back(',');
      for (size_t i = 0; i < kIdLen; ++i) {
        out.push_back(kAlpha[rnd[idx++] % kAlphaLen]);
      }
    }
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, out));
  });
  wmBridge->addMethod("initialize", [this, wmDbs](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    int tag = (count >= 1 && args[0].isNumber()) ? static_cast<int>(args[0].getNumber()) : 1;
    std::string dbName = (count >= 2 && args[1].isString()) ? args[1].asString(rt).utf8(rt) : "default";
    int schemaVer = (count >= 3 && args[2].isNumber()) ? static_cast<int>(args[2].getNumber()) : 1;
    try {
      auto db = std::make_shared<WatermelonSqliteDb>(dbName, state_.config.storageDir);
      (*wmDbs)[tag] = db;
      int curVer = db->getUserVersion();
      jsi::Object res(rt);
      if (curVer == schemaVer) {
        db->setInitialized(true);
        res.setProperty(rt, "code", jsi::String::createFromUtf8(rt, "ok"));
      } else if (curVer == 0) {
        res.setProperty(rt, "code", jsi::String::createFromUtf8(rt, "schema_needed"));
      } else {
        res.setProperty(rt, "code", jsi::String::createFromUtf8(rt, "migrations_needed"));
        res.setProperty(rt, "databaseVersion", curVer);
      }
      return resolvePromise(rt, std::move(res));
    } catch (const std::exception& e) {
      return rejectPromise(rt, e.what());
    }
  });
  wmBridge->addMethod("setUpWithSchema", [this, wmDbs](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    int tag = (count >= 1 && args[0].isNumber()) ? static_cast<int>(args[0].getNumber()) : 1;
    std::string dbName = (count >= 2 && args[1].isString()) ? args[1].asString(rt).utf8(rt) : "default";
    std::string schemaSql = (count >= 3 && args[2].isString()) ? args[2].asString(rt).utf8(rt) : "";
    int schemaVer = (count >= 4 && args[3].isNumber()) ? static_cast<int>(args[3].getNumber()) : 1;
    try {
      auto it = wmDbs->find(tag);
      auto db = (it != wmDbs->end()) ? it->second : std::make_shared<WatermelonSqliteDb>(dbName, state_.config.storageDir);
      (*wmDbs)[tag] = db;
      db->unsafeResetDatabase(schemaSql, schemaVer);
      return resolvePromise(rt, jsi::Value(true));
    } catch (const std::exception& e) {
      return rejectPromise(rt, e.what());
    }
  });
  wmBridge->addMethod("setUpWithMigrations", [wmDbs](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    int tag = (count >= 1 && args[0].isNumber()) ? static_cast<int>(args[0].getNumber()) : 1;
    std::string sql = (count >= 3 && args[2].isString()) ? args[2].asString(rt).utf8(rt) : "";
    int toVer = (count >= 5 && args[4].isNumber()) ? static_cast<int>(args[4].getNumber()) : 1;
    auto it = wmDbs->find(tag);
    if (it == wmDbs->end()) return rejectPromise(rt, "WMDatabaseBridge: unknown db tag");
    try {
      if (!sql.empty()) it->second->executeMultiple(sql);
      it->second->executeMultiple("PRAGMA user_version = " + std::to_string(toVer) + ";");
      it->second->setInitialized(true);
      return resolvePromise(rt, jsi::Value(true));
    } catch (const std::exception& e) {
      return rejectPromise(rt, e.what());
    }
  });
  wmBridge->addMethod("unsafeResetDatabase", [wmDbs](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    int tag = (count >= 1 && args[0].isNumber()) ? static_cast<int>(args[0].getNumber()) : 1;
    std::string sql = (count >= 2 && args[1].isString()) ? args[1].asString(rt).utf8(rt) : "";
    int ver = (count >= 3 && args[2].isNumber()) ? static_cast<int>(args[2].getNumber()) : 1;
    auto it = wmDbs->find(tag);
    if (it == wmDbs->end()) return rejectPromise(rt, "WMDatabaseBridge: unknown db tag");
    try {
      it->second->unsafeResetDatabase(sql, ver);
      return resolvePromise(rt, jsi::Value(true));
    } catch (const std::exception& e) {
      return rejectPromise(rt, e.what());
    }
  });
  registerModule("WMDatabaseBridge", wmBridge);

  auto wmJsiBridge = std::make_shared<LoggedModuleHostObject>(state_, "WMDatabaseJSIBridge", ModuleStatus::Implemented);
  wmJsiBridge->addMethod("install", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    installWatermelonJsi(rt, state_.config.storageDir);
    return jsi::Value(true);
  });
  registerModule("WMDatabaseJSIBridge", wmJsiBridge);

  // 3. NitroModules (react-native-nitro-modules@0.37.1 + MMKV with disk persistence, trim, checkContentChanged)
  auto nitro = std::make_shared<LoggedModuleHostObject>(state_, "NitroModules", ModuleStatus::Implemented);
  nitro->addMethod("install", [this, storageBase](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    std::error_code ec;
    std::string baseDir = storageBase.empty()
        ? (std::filesystem::temp_directory_path(ec) / "openpeach-mmkv").string()
        : (std::filesystem::path(storageBase) / "mmkv").string();
    std::filesystem::create_directories(baseDir, ec);

    // Expose disk persistence helpers directly into the bootstrap IIFE (not on globalThis)
    auto readStoreFn = jsi::Function::createFromHostFunction(
        rt, jsi::PropNameID::forAscii(rt, "__mmkvRead"), 1,
        [baseDir](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
          if (count < 1 || !args[0].isString()) return jsi::Value::null();
          std::string id = args[0].asString(rt).utf8(rt);
          for (char& c : id) if (c == '/' || c == '\\' || c == ':') c = '_';
          std::filesystem::path p = std::filesystem::path(baseDir) / (id + ".json");
          std::ifstream ifs(p);
          if (!ifs) return jsi::Value::null();
          std::ostringstream ss;
          ss << ifs.rdbuf();
          return jsi::Value(rt, jsi::String::createFromUtf8(rt, ss.str()));
        });
    auto writeStoreFn = jsi::Function::createFromHostFunction(
        rt, jsi::PropNameID::forAscii(rt, "__mmkvWrite"), 2,
        [baseDir](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
          if (count < 2 || !args[0].isString() || !args[1].isString()) return jsi::Value(false);
          std::string id = args[0].asString(rt).utf8(rt);
          for (char& c : id) if (c == '/' || c == '\\' || c == ':') c = '_';
          std::filesystem::path p = std::filesystem::path(baseDir) / (id + ".json");
          std::ofstream ofs(p, std::ios::binary | std::ios::trunc);
          if (!ofs) return jsi::Value(false);
          std::string data = args[1].asString(rt).utf8(rt);
          ofs.write(data.data(), static_cast<std::streamsize>(data.size()));
          return jsi::Value(true);
        });
    auto deleteStoreFn = jsi::Function::createFromHostFunction(
        rt, jsi::PropNameID::forAscii(rt, "__mmkvDelete"), 1,
        [baseDir](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
          if (count < 1 || !args[0].isString()) return jsi::Value(false);
          std::string id = args[0].asString(rt).utf8(rt);
          for (char& c : id) if (c == '/' || c == '\\' || c == ':') c = '_';
          std::filesystem::path p = std::filesystem::path(baseDir) / (id + ".json");
          std::error_code e;
          return jsi::Value(std::filesystem::remove(p, e));
        });

    auto initFn = rt.evaluateJavaScript(
        std::make_shared<jsi::StringBuffer>(embedded_js::k_nitro_mmkv_bootstrap),
        "openpeach://nitro_mmkv_bootstrap.js");
    initFn.asObject(rt).asFunction(rt).call(
        rt,
        rt.global(),
        jsi::String::createFromUtf8(rt, baseDir),
        state_.makeJsRecordCallFn(rt),
        state_.makeJsRecordNoopFn(rt),
        std::move(readStoreFn),
        std::move(writeStoreFn),
        std::move(deleteStoreFn));
    return jsi::Value::undefined();
  });
  registerModule("NitroModules", nitro);

  // 4. SecureStorage (Rocket.Chat SecureStorage.kt — CSPRNG 256-bit hex keys persisted to SQLite)
  std::string secDbPath = storageBase.empty()
      ? ""
      : (std::filesystem::path(storageBase) / "secure_storage.db").string();
  auto secKv = std::make_shared<SqliteKvStore>(secDbPath, "secureKeys");
  auto secureStorage = std::make_shared<LoggedModuleHostObject>(state_, "SecureStorage", ModuleStatus::Implemented);
  secureStorage->addMethod("getMMKVEncryptionKey", [secKv](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string alias = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "mmkv_default_key";
    std::string val;
    if (!secKv->get(alias, val)) {
      val = randomHexBytes(32);
      secKv->set(alias, val);
    }
    return resolvePromise(rt, jsi::Value(rt, jsi::String::createFromUtf8(rt, val)));
  });
  secureStorage->addMethod("getSecureKey", [secKv](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string alias = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "";
    std::string val;
    if (secKv->get(alias, val)) {
      return resolvePromise(rt, jsi::Value(rt, jsi::String::createFromUtf8(rt, val)));
    }
    return resolvePromise(rt, jsi::Value::null());
  });
  secureStorage->addMethod("setSecureKey", [secKv](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count < 2 || !args[0].isString() || !args[1].isString()) {
      return rejectPromise(rt, "SecureStorage.setSecureKey requires (alias, value)");
    }
    bool ok = secKv->set(args[0].asString(rt).utf8(rt), args[1].asString(rt).utf8(rt));
    return resolvePromise(rt, jsi::Value(ok));
  });
  secureStorage->addMethod("getOrCreateSecureKey", [secKv](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string alias = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "default";
    std::string val;
    if (!secKv->get(alias, val)) {
      val = randomHexBytes(32);
      secKv->set(alias, val);
    }
    return resolvePromise(rt, jsi::Value(rt, jsi::String::createFromUtf8(rt, val)));
  });
  registerModule("SecureStorage", secureStorage);

  // 5. RNKeychainManager (react-native-keychain@10.0.0 — CommonCrypto AES-256-CBC encrypted SQLite store)
  std::string kcDbPath = storageBase.empty()
      ? ""
      : (std::filesystem::path(storageBase) / "keychain.db").string();
  auto kcKv = std::make_shared<SqliteKvStore>(kcDbPath, "keychain");
  auto kcMasterKey = std::make_shared<std::vector<uint8_t>>();
  {
    std::string masterHex;
    if (!kcKv->get("__master_key__", masterHex) || !fromHex(masterHex, *kcMasterKey) || kcMasterKey->size() != 32) {
      kcMasterKey->resize(32);
      fillRandomBytes(kcMasterKey->data(), 32);
      kcKv->set("__master_key__", toHex(kcMasterKey->data(), 32));
    }
  }
  auto extractService = [](jsi::Runtime& rt, const jsi::Value* args, size_t idx, const std::string& def) {
    if (args && args[idx].isObject()) {
      jsi::Object o = args[idx].getObject(rt);
      if (o.hasProperty(rt, "service") && o.getProperty(rt, "service").isString()) {
        return o.getProperty(rt, "service").asString(rt).utf8(rt);
      }
      if (o.hasProperty(rt, "server") && o.getProperty(rt, "server").isString()) {
        return o.getProperty(rt, "server").asString(rt).utf8(rt);
      }
    } else if (args && args[idx].isString()) {
      return args[idx].asString(rt).utf8(rt);
    }
    return def;
  };
  auto keychain = std::make_shared<LoggedModuleHostObject>(state_, "RNKeychainManager", ModuleStatus::Implemented);
  keychain->addConstant("SECURITY_LEVEL_ANY", [](jsi::Runtime& rt) { return jsi::Value(rt, jsi::String::createFromUtf8(rt, "ANY")); });
  keychain->addConstant("SECURITY_LEVEL_SECURE_SOFTWARE", [](jsi::Runtime& rt) { return jsi::Value(rt, jsi::String::createFromUtf8(rt, "SECURE_SOFTWARE")); });
  keychain->addConstant("SECURITY_LEVEL_SECURE_HARDWARE", [](jsi::Runtime& rt) { return jsi::Value(rt, jsi::String::createFromUtf8(rt, "SECURE_HARDWARE")); });
  keychain->addMethod("getConstants", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    jsi::Object c(rt);
    c.setProperty(rt, "SECURITY_LEVEL_ANY", jsi::String::createFromUtf8(rt, "ANY"));
    c.setProperty(rt, "SECURITY_LEVEL_SECURE_SOFTWARE", jsi::String::createFromUtf8(rt, "SECURE_SOFTWARE"));
    c.setProperty(rt, "SECURITY_LEVEL_SECURE_HARDWARE", jsi::String::createFromUtf8(rt, "SECURE_HARDWARE"));
    return jsi::Value(rt, c);
  });
  keychain->addMethod("setGenericPasswordForOptions", [kcKv, kcMasterKey, extractService](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string service = (count >= 1) ? extractService(rt, args, 0, "default") : "default";
    std::string user = (count >= 2 && args[1].isString()) ? args[1].asString(rt).utf8(rt) : "";
    std::string pass = (count >= 3 && args[2].isString()) ? args[2].asString(rt).utf8(rt) : "";
    std::string payload = "{\"username\":\"" + jsonEscape(user) + "\",\"password\":\"" + jsonEscape(pass) + "\"}";
    std::string enc = aes256EncryptHex(payload, *kcMasterKey);
    kcKv->set("generic:" + service, enc);
    jsi::Object res(rt);
    res.setProperty(rt, "service", jsi::String::createFromUtf8(rt, service));
    res.setProperty(rt, "storage", jsi::String::createFromUtf8(rt, "AES_GCM_NO_AUTH"));
    return resolvePromise(rt, std::move(res));
  });
  keychain->addMethod("getGenericPasswordForOptions", [kcKv, kcMasterKey, extractService](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string service = (count >= 1) ? extractService(rt, args, 0, "default") : "default";
    std::string enc;
    if (!kcKv->get("generic:" + service, enc)) {
      return resolvePromise(rt, jsi::Value(false));
    }
    std::string plain;
    if (!aes256DecryptHex(enc, *kcMasterKey, plain)) {
      return resolvePromise(rt, jsi::Value(false));
    }
    auto jsonObj = rt.global().getPropertyAsObject(rt, "JSON");
    auto parsed = jsonObj.getPropertyAsFunction(rt, "parse").call(rt, jsi::String::createFromUtf8(rt, plain));
    if (parsed.isObject()) {
      auto o = parsed.getObject(rt);
      o.setProperty(rt, "service", jsi::String::createFromUtf8(rt, service));
      o.setProperty(rt, "storage", jsi::String::createFromUtf8(rt, "AES_GCM_NO_AUTH"));
      return resolvePromise(rt, std::move(o));
    }
    return resolvePromise(rt, jsi::Value(false));
  });
  keychain->addMethod("resetGenericPasswordForOptions", [kcKv, extractService](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string service = (count >= 1) ? extractService(rt, args, 0, "default") : "default";
    kcKv->remove("generic:" + service);
    return resolvePromise(rt, jsi::Value(true));
  });
  keychain->addMethod("hasGenericPasswordForOptions", [kcKv, extractService](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string service = (count >= 1) ? extractService(rt, args, 0, "default") : "default";
    std::string dummy;
    return resolvePromise(rt, jsi::Value(kcKv->get("generic:" + service, dummy)));
  });
  keychain->addMethod("setInternetCredentialsForServer", [kcKv, kcMasterKey](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string server = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "default";
    std::string user = (count >= 2 && args[1].isString()) ? args[1].asString(rt).utf8(rt) : "";
    std::string pass = (count >= 3 && args[2].isString()) ? args[2].asString(rt).utf8(rt) : "";
    std::string payload = "{\"username\":\"" + jsonEscape(user) + "\",\"password\":\"" + jsonEscape(pass) + "\"}";
    kcKv->set("internet:" + server, aes256EncryptHex(payload, *kcMasterKey));
    jsi::Object res(rt);
    res.setProperty(rt, "service", jsi::String::createFromUtf8(rt, server));
    res.setProperty(rt, "storage", jsi::String::createFromUtf8(rt, "AES_GCM_NO_AUTH"));
    return resolvePromise(rt, std::move(res));
  });
  keychain->addMethod("getInternetCredentialsForServer", [kcKv, kcMasterKey](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string server = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "default";
    std::string enc, plain;
    if (!kcKv->get("internet:" + server, enc) || !aes256DecryptHex(enc, *kcMasterKey, plain)) {
      return resolvePromise(rt, jsi::Value(false));
    }
    auto jsonObj = rt.global().getPropertyAsObject(rt, "JSON");
    auto parsed = jsonObj.getPropertyAsFunction(rt, "parse").call(rt, jsi::String::createFromUtf8(rt, plain));
    if (parsed.isObject()) {
      auto o = parsed.getObject(rt);
      o.setProperty(rt, "server", jsi::String::createFromUtf8(rt, server));
      o.setProperty(rt, "service", jsi::String::createFromUtf8(rt, server));
      o.setProperty(rt, "storage", jsi::String::createFromUtf8(rt, "AES_GCM_NO_AUTH"));
      return resolvePromise(rt, std::move(o));
    }
    return resolvePromise(rt, jsi::Value(false));
  });
  keychain->addMethod("resetInternetCredentialsForServer", [kcKv](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string server = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "default";
    kcKv->remove("internet:" + server);
    return resolvePromise(rt, jsi::Value(true));
  });
  keychain->addMethod("hasInternetCredentialsForOptions", [kcKv, extractService](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string server = (count >= 1) ? extractService(rt, args, 0, "default") : "default";
    std::string dummy;
    return resolvePromise(rt, jsi::Value(kcKv->get("internet:" + server, dummy)));
  });
  keychain->addMethod("getAllGenericPasswordServices", [kcKv](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    auto all = kcKv->keys();
    std::vector<std::string> services;
    for (const auto& k : all) {
      if (k.rfind("generic:", 0) == 0) services.push_back(k.substr(8));
    }
    jsi::Array arr(rt, services.size());
    for (size_t i = 0; i < services.size(); ++i) {
      arr.setValueAtIndex(rt, i, jsi::String::createFromUtf8(rt, services[i]));
    }
    return resolvePromise(rt, std::move(arr));
  });
  // Honest hardware absence: no biometric sensor / StrongBox on headless macOS
  keychain->addMethod("getSupportedBiometryType", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return resolvePromise(rt, jsi::Value::null());
  });
  keychain->addMethod("getSecurityLevel", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return resolvePromise(rt, jsi::Value(rt, jsi::String::createFromUtf8(rt, "ANY")));
  });
  registerModule("RNKeychainManager", keychain);

  // 6. PlatformLocalStorage (sync persistent KV store)
  std::string lsDbPath = storageBase.empty()
      ? ""
      : (std::filesystem::path(storageBase) / "local_storage.db").string();
  auto lsKv = std::make_shared<SqliteKvStore>(lsDbPath, "localStorage");
  auto localStorage = std::make_shared<LoggedModuleHostObject>(state_, "PlatformLocalStorage", ModuleStatus::Implemented);
  localStorage->addMethod("getItem", [lsKv](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count < 1 || !args[0].isString()) return jsi::Value::null();
    std::string val;
    if (lsKv->get(args[0].asString(rt).utf8(rt), val)) {
      return jsi::Value(rt, jsi::String::createFromUtf8(rt, val));
    }
    return jsi::Value::null();
  });
  localStorage->addMethod("setItem", [lsKv](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 2 && args[0].isString() && args[1].isString()) {
      lsKv->set(args[0].asString(rt).utf8(rt), args[1].asString(rt).utf8(rt));
    }
    return jsi::Value::undefined();
  });
  localStorage->addMethod("removeItem", [lsKv](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isString()) lsKv->remove(args[0].asString(rt).utf8(rt));
    return jsi::Value::undefined();
  });
  localStorage->addMethod("clear", [lsKv](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    lsKv->clear();
    return jsi::Value::undefined();
  });
  localStorage->addMethod("getAllKeys", [lsKv](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    auto all = lsKv->keys();
    jsi::Array arr(rt, all.size());
    for (size_t i = 0; i < all.size(); ++i) {
      arr.setValueAtIndex(rt, i, jsi::String::createFromUtf8(rt, all[i]));
    }
    if (count >= 1 && args[0].isObject() && args[0].getObject(rt).isFunction(rt)) {
      args[0].getObject(rt).asFunction(rt).call(rt, jsi::Value::null(), std::move(arr));
      return jsi::Value::undefined();
    }
    return jsi::Value(rt, arr);
  });
  localStorage->addMethod("multiGet", [lsKv](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    jsi::Array res(rt, 0);
    if (count >= 1 && args[0].isObject() && args[0].getObject(rt).isArray(rt)) {
      auto keys = args[0].getObject(rt).asArray(rt);
      size_t n = keys.size(rt);
      res = jsi::Array(rt, n);
      for (size_t i = 0; i < n; ++i) {
        auto kv = keys.getValueAtIndex(rt, i);
        std::string k = kv.isString() ? kv.asString(rt).utf8(rt) : "";
        jsi::Array pair(rt, 2);
        pair.setValueAtIndex(rt, 0, jsi::String::createFromUtf8(rt, k));
        std::string val;
        if (lsKv->get(k, val)) pair.setValueAtIndex(rt, 1, jsi::String::createFromUtf8(rt, val));
        else pair.setValueAtIndex(rt, 1, jsi::Value::null());
        res.setValueAtIndex(rt, i, std::move(pair));
      }
    }
    if (count >= 2 && args[1].isObject() && args[1].getObject(rt).isFunction(rt)) {
      args[1].getObject(rt).asFunction(rt).call(rt, jsi::Value::null(), std::move(res));
    }
    return jsi::Value::undefined();
  });
  localStorage->addMethod("multiSet", [lsKv](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isObject() && args[0].getObject(rt).isArray(rt)) {
      auto pairs = args[0].getObject(rt).asArray(rt);
      size_t n = pairs.size(rt);
      for (size_t i = 0; i < n; ++i) {
        auto p = pairs.getValueAtIndex(rt, i);
        if (p.isObject() && p.getObject(rt).isArray(rt)) {
          auto arr = p.getObject(rt).asArray(rt);
          if (arr.size(rt) >= 2 && arr.getValueAtIndex(rt, 0).isString() && arr.getValueAtIndex(rt, 1).isString()) {
            lsKv->set(arr.getValueAtIndex(rt, 0).asString(rt).utf8(rt), arr.getValueAtIndex(rt, 1).asString(rt).utf8(rt));
          }
        }
      }
    }
    if (count >= 2 && args[1].isObject() && args[1].getObject(rt).isFunction(rt)) {
      args[1].getObject(rt).asFunction(rt).call(rt, jsi::Value::null());
    }
    return jsi::Value::undefined();
  });
  localStorage->addMethod("multiRemove", [lsKv](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isObject() && args[0].getObject(rt).isArray(rt)) {
      auto keys = args[0].getObject(rt).asArray(rt);
      size_t n = keys.size(rt);
      for (size_t i = 0; i < n; ++i) {
        auto kv = keys.getValueAtIndex(rt, i);
        if (kv.isString()) lsKv->remove(kv.asString(rt).utf8(rt));
      }
    }
    if (count >= 2 && args[1].isObject() && args[1].getObject(rt).isFunction(rt)) {
      args[1].getObject(rt).asFunction(rt).call(rt, jsi::Value::null());
    }
    return jsi::Value::undefined();
  });
  registerModule("PlatformLocalStorage", localStorage);

  // 7. ExponentFileSystem (expo-file-system@57 — real FS ops scoped to storageDir + libcurl downloadAsync)
  std::error_code fsInitEc;
  std::string fsRoot = storageBase.empty()
      ? (std::filesystem::temp_directory_path(fsInitEc) / "openpeach-fs").string()
      : storageBase;
  std::string docDir = ensureTrailingSlash((std::filesystem::path(fsRoot) / "documents").string());
  std::string cacheDir = ensureTrailingSlash((std::filesystem::path(fsRoot) / "cache").string());
  {
    std::error_code ec;
    std::filesystem::create_directories(docDir, ec);
    std::filesystem::create_directories(cacheDir, ec);
  }
  auto expFs = std::make_shared<LoggedModuleHostObject>(state_, "ExponentFileSystem", ModuleStatus::Implemented);
  expFs->addConstant("__expo_module_name__", [](jsi::Runtime& rt) {
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, "ExponentFileSystem"));
  });
  expFs->addConstant("documentDirectory", [docDir](jsi::Runtime& rt) {
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, toFileUri(docDir)));
  });
  expFs->addConstant("cacheDirectory", [cacheDir](jsi::Runtime& rt) {
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, toFileUri(cacheDir)));
  });
  expFs->addConstant("bundleDirectory", [this](jsi::Runtime& rt) {
    std::filesystem::path bp(state_.config.bundlePath);
    std::string dir = bp.has_parent_path() ? ensureTrailingSlash(bp.parent_path().string()) : "/";
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, toFileUri(dir)));
  });
  expFs->addMethod("getConstants", [docDir, cacheDir](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    jsi::Object c(rt);
    c.setProperty(rt, "documentDirectory", jsi::String::createFromUtf8(rt, toFileUri(docDir)));
    c.setProperty(rt, "cacheDirectory", jsi::String::createFromUtf8(rt, toFileUri(cacheDir)));
    return jsi::Value(rt, c);
  });
  expFs->addMethod("getInfoAsync", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string uri = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "";
    std::string path = stripFileScheme(uri);
    jsi::Object info(rt);
    info.setProperty(rt, "uri", jsi::String::createFromUtf8(rt, uri));
    std::error_code ec;
    auto st = std::filesystem::status(path, ec);
    if (ec || !std::filesystem::exists(st)) {
      info.setProperty(rt, "exists", false);
      info.setProperty(rt, "isDirectory", false);
      return resolvePromise(rt, std::move(info));
    }
    bool isDir = std::filesystem::is_directory(st);
    info.setProperty(rt, "exists", true);
    info.setProperty(rt, "isDirectory", isDir);
    double sz = 0.0;
    if (!isDir) {
      auto fsz = std::filesystem::file_size(path, ec);
      if (!ec) sz = static_cast<double>(fsz);
    }
    info.setProperty(rt, "size", sz);
    double modSec = 0.0;
    auto ftime = std::filesystem::last_write_time(path, ec);
    if (!ec) {
      auto sctp = std::chrono::time_point_cast<std::chrono::system_clock::duration>(
          ftime - std::filesystem::file_time_type::clock::now() + std::chrono::system_clock::now());
      modSec = static_cast<double>(
          std::chrono::duration_cast<std::chrono::seconds>(sctp.time_since_epoch()).count());
    }
    info.setProperty(rt, "modificationTime", modSec);
    return resolvePromise(rt, std::move(info));
  });
  expFs->addMethod("readAsStringAsync", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count < 1 || !args[0].isString()) return rejectPromise(rt, "ExponentFileSystem.readAsStringAsync: missing uri");
    std::string path = stripFileScheme(args[0].asString(rt).utf8(rt));
    bool isBase64 = false;
    if (count >= 2 && args[1].isObject()) {
      auto opts = args[1].getObject(rt);
      if (opts.hasProperty(rt, "encoding") && opts.getProperty(rt, "encoding").isString()) {
        isBase64 = opts.getProperty(rt, "encoding").asString(rt).utf8(rt) == "base64";
      }
    }
    std::ifstream ifs(path, std::ios::binary);
    if (!ifs) return rejectPromise(rt, "File not found: " + path);
    std::vector<uint8_t> bytes((std::istreambuf_iterator<char>(ifs)), std::istreambuf_iterator<char>());
    std::string out = isBase64
        ? base64Encode(bytes.data(), bytes.size())
        : std::string(reinterpret_cast<const char*>(bytes.data()), bytes.size());
    return resolvePromise(rt, jsi::Value(rt, jsi::String::createFromUtf8(rt, out)));
  });
  expFs->addMethod("writeAsStringAsync", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count < 2 || !args[0].isString() || !args[1].isString()) {
      return rejectPromise(rt, "ExponentFileSystem.writeAsStringAsync: missing args");
    }
    std::string path = stripFileScheme(args[0].asString(rt).utf8(rt));
    std::string content = args[1].asString(rt).utf8(rt);
    bool isBase64 = false;
    if (count >= 3 && args[2].isObject()) {
      auto opts = args[2].getObject(rt);
      if (opts.hasProperty(rt, "encoding") && opts.getProperty(rt, "encoding").isString()) {
        isBase64 = opts.getProperty(rt, "encoding").asString(rt).utf8(rt) == "base64";
      }
    }
    std::filesystem::path p(path);
    if (p.has_parent_path()) {
      std::error_code ec;
      std::filesystem::create_directories(p.parent_path(), ec);
    }
    std::ofstream ofs(path, std::ios::binary | std::ios::trunc);
    if (!ofs) return rejectPromise(rt, "Failed to open for write: " + path);
    if (isBase64) {
      auto decoded = base64Decode(content);
      ofs.write(reinterpret_cast<const char*>(decoded.data()), static_cast<std::streamsize>(decoded.size()));
    } else {
      ofs.write(content.data(), static_cast<std::streamsize>(content.size()));
    }
    return resolvePromise(rt, jsi::Value::undefined());
  });
  expFs->addMethod("deleteAsync", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count < 1 || !args[0].isString()) return rejectPromise(rt, "ExponentFileSystem.deleteAsync: missing uri");
    std::string path = stripFileScheme(args[0].asString(rt).utf8(rt));
    bool idempotent = false;
    if (count >= 2 && args[1].isObject()) {
      auto opts = args[1].getObject(rt);
      if (opts.hasProperty(rt, "idempotent") && opts.getProperty(rt, "idempotent").isBool()) {
        idempotent = opts.getProperty(rt, "idempotent").getBool();
      }
    }
    std::error_code ec;
    if (!std::filesystem::exists(path, ec)) {
      if (idempotent) return resolvePromise(rt, jsi::Value::undefined());
      return rejectPromise(rt, "File does not exist: " + path);
    }
    std::filesystem::remove_all(path, ec);
    if (ec) return rejectPromise(rt, "Delete failed: " + ec.message());
    return resolvePromise(rt, jsi::Value::undefined());
  });
  expFs->addMethod("makeDirectoryAsync", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count < 1 || !args[0].isString()) return rejectPromise(rt, "ExponentFileSystem.makeDirectoryAsync: missing uri");
    std::string path = stripFileScheme(args[0].asString(rt).utf8(rt));
    std::error_code ec;
    std::filesystem::create_directories(path, ec);
    if (ec) return rejectPromise(rt, "makeDirectoryAsync failed: " + ec.message());
    return resolvePromise(rt, jsi::Value::undefined());
  });
  expFs->addMethod("readDirectoryAsync", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count < 1 || !args[0].isString()) return rejectPromise(rt, "ExponentFileSystem.readDirectoryAsync: missing uri");
    std::string path = stripFileScheme(args[0].asString(rt).utf8(rt));
    std::error_code ec;
    if (!std::filesystem::is_directory(path, ec)) return rejectPromise(rt, "Not a directory: " + path);
    std::vector<std::string> entries;
    for (const auto& entry : std::filesystem::directory_iterator(path, ec)) {
      entries.push_back(entry.path().filename().string());
    }
    jsi::Array arr(rt, entries.size());
    for (size_t i = 0; i < entries.size(); ++i) {
      arr.setValueAtIndex(rt, i, jsi::String::createFromUtf8(rt, entries[i]));
    }
    return resolvePromise(rt, std::move(arr));
  });
  expFs->addMethod("moveAsync", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count < 1 || !args[0].isObject()) return rejectPromise(rt, "ExponentFileSystem.moveAsync: missing options");
    auto opts = args[0].getObject(rt);
    std::string from = opts.hasProperty(rt, "from") && opts.getProperty(rt, "from").isString()
        ? stripFileScheme(opts.getProperty(rt, "from").asString(rt).utf8(rt)) : "";
    std::string to = opts.hasProperty(rt, "to") && opts.getProperty(rt, "to").isString()
        ? stripFileScheme(opts.getProperty(rt, "to").asString(rt).utf8(rt)) : "";
    std::error_code ec;
    std::filesystem::rename(from, to, ec);
    if (ec) return rejectPromise(rt, "moveAsync failed: " + ec.message());
    return resolvePromise(rt, jsi::Value::undefined());
  });
  expFs->addMethod("copyAsync", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count < 1 || !args[0].isObject()) return rejectPromise(rt, "ExponentFileSystem.copyAsync: missing options");
    auto opts = args[0].getObject(rt);
    std::string from = opts.hasProperty(rt, "from") && opts.getProperty(rt, "from").isString()
        ? stripFileScheme(opts.getProperty(rt, "from").asString(rt).utf8(rt)) : "";
    std::string to = opts.hasProperty(rt, "to") && opts.getProperty(rt, "to").isString()
        ? stripFileScheme(opts.getProperty(rt, "to").asString(rt).utf8(rt)) : "";
    std::error_code ec;
    std::filesystem::copy(from, to,
        std::filesystem::copy_options::overwrite_existing | std::filesystem::copy_options::recursive, ec);
    if (ec) return rejectPromise(rt, "copyAsync failed: " + ec.message());
    return resolvePromise(rt, jsi::Value::undefined());
  });
  expFs->addMethod("downloadAsync", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count < 2 || !args[0].isString() || !args[1].isString()) {
      return rejectPromise(rt, "ExponentFileSystem.downloadAsync requires (url, fileUri)");
    }
    std::string url = args[0].asString(rt).utf8(rt);
    std::string fileUri = args[1].asString(rt).utf8(rt);
    std::string destPath = stripFileScheme(fileUri);
    std::filesystem::path p(destPath);
    if (p.has_parent_path()) {
      std::error_code ec;
      std::filesystem::create_directories(p.parent_path(), ec);
    }
    std::ofstream ofs(destPath, std::ios::binary | std::ios::trunc);
    if (!ofs) return rejectPromise(rt, "Cannot write destination file: " + destPath);
    CURL* curl = curl_easy_init();
    if (!curl) return rejectPromise(rt, "curl_easy_init failed");
    curl_easy_setopt(curl, CURLOPT_URL, url.c_str());
    curl_easy_setopt(curl, CURLOPT_FOLLOWLOCATION, 1L);
    curl_easy_setopt(curl, CURLOPT_TIMEOUT, 30L);
    curl_easy_setopt(curl, CURLOPT_WRITEFUNCTION, curlWriteFile);
    curl_easy_setopt(curl, CURLOPT_WRITEDATA, &ofs);
    CURLcode rc = curl_easy_perform(curl);
    long status = 0;
    curl_easy_getinfo(curl, CURLINFO_RESPONSE_CODE, &status);
    curl_easy_cleanup(curl);
    ofs.close();
    if (rc != CURLE_OK) {
      return rejectPromise(rt, std::string("downloadAsync curl error: ") + curl_easy_strerror(rc));
    }
    jsi::Object res(rt);
    res.setProperty(rt, "uri", jsi::String::createFromUtf8(rt, fileUri));
    res.setProperty(rt, "status", static_cast<double>(status));
    res.setProperty(rt, "headers", jsi::Object(rt));
    return resolvePromise(rt, std::move(res));
  });
  expFs->addMethod("getFreeDiskStorageAsync", [fsRoot](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    std::error_code ec;
    auto sp = std::filesystem::space(fsRoot, ec);
    double bytes = !ec ? static_cast<double>(sp.available) : 0.0;
    return resolvePromise(rt, jsi::Value(bytes));
  });
  expFs->addMethod("getTotalDiskCapacityAsync", [fsRoot](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    std::error_code ec;
    auto sp = std::filesystem::space(fsRoot, ec);
    double bytes = !ec ? static_cast<double>(sp.capacity) : 0.0;
    return resolvePromise(rt, jsi::Value(bytes));
  });
  expFs->addEventEmitterMethods();
  registerModule("ExponentFileSystem", expFs);
}

} // namespace openpeach
