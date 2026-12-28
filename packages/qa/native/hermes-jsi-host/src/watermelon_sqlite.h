#pragma once

#include <jsi/jsi.h>
#include <sqlite3.h>

#include <filesystem>
#include <memory>
#include <stdexcept>
#include <string>
#include <unordered_set>
#include <vector>

namespace openpeach {

class WatermelonSqliteDb : public facebook::jsi::HostObject {
 public:
  WatermelonSqliteDb(const std::string& dbName, const std::string& storageDir) {
    std::string path = ":memory:";
    if (!storageDir.empty()) {
      std::filesystem::create_directories(storageDir);
      std::string safeName = dbName;
      for (char& c : safeName) {
        if (c == '/' || c == '\\' || c == ':') c = '_';
      }
      if (safeName.empty()) safeName = "default";
      path = (std::filesystem::path(storageDir) / (safeName + ".sqlite")).string();
    }
    int rc = sqlite3_open(path.c_str(), &db_);
    if (rc != SQLITE_OK || !db_) {
      std::string msg = db_ ? sqlite3_errmsg(db_) : "sqlite3_open failed";
      if (db_) {
        sqlite3_close(db_);
        db_ = nullptr;
      }
      throw std::runtime_error("WatermelonSqliteDb open failed: " + msg);
    }
  }

  ~WatermelonSqliteDb() override {
    close();
  }

  void close() {
    if (db_) {
      sqlite3_close(db_);
      db_ = nullptr;
    }
    initialized_ = false;
  }

  bool isInitialized() const { return initialized_; }
  void setInitialized(bool v) { initialized_ = v; }

  int getUserVersion() {
    sqlite3_stmt* stmt = nullptr;
    int version = 0;
    if (sqlite3_prepare_v2(db_, "PRAGMA user_version", -1, &stmt, nullptr) == SQLITE_OK) {
      if (sqlite3_step(stmt) == SQLITE_ROW) {
        version = sqlite3_column_int(stmt, 0);
      }
      sqlite3_finalize(stmt);
    }
    return version;
  }

  void executeMultiple(const std::string& sql) {
    char* err = nullptr;
    int rc = sqlite3_exec(db_, sql.c_str(), nullptr, nullptr, &err);
    if (rc != SQLITE_OK) {
      std::string msg = err ? err : sqlite3_errmsg(db_);
      if (err) sqlite3_free(err);
      throw std::runtime_error("SQLite exec failed: " + msg);
    }
  }

  void unsafeResetDatabase(const std::string& schemaSql, int schemaVersion) {
    cachedRecords_.clear();
    // Drop all existing user tables first
    std::vector<std::string> tables;
    sqlite3_stmt* stmt = nullptr;
    if (sqlite3_prepare_v2(db_, "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'", -1, &stmt, nullptr) == SQLITE_OK) {
      while (sqlite3_step(stmt) == SQLITE_ROW) {
        const unsigned char* name = sqlite3_column_text(stmt, 0);
        if (name) tables.emplace_back(reinterpret_cast<const char*>(name));
      }
      sqlite3_finalize(stmt);
    }
    for (const auto& t : tables) {
      executeMultiple("DROP TABLE IF EXISTS \"" + t + "\";");
    }
    executeMultiple(schemaSql);
    executeMultiple("PRAGMA user_version = " + std::to_string(schemaVersion) + ";");
    initialized_ = true;
  }

  void migrate(const std::string& migrationSql, int toVersion) {
    executeMultiple("BEGIN EXCLUSIVE;");
    try {
      executeMultiple(migrationSql);
      executeMultiple("PRAGMA user_version = " + std::to_string(toVersion) + ";");
      executeMultiple("COMMIT;");
      initialized_ = true;
    } catch (...) {
      sqlite3_exec(db_, "ROLLBACK;", nullptr, nullptr, nullptr);
      throw;
    }
  }

  static void bindArgs(facebook::jsi::Runtime& rt, sqlite3_stmt* stmt, const facebook::jsi::Array& args) {
    size_t len = args.size(rt);
    for (size_t i = 0; i < len; ++i) {
      int idx = static_cast<int>(i + 1);
      facebook::jsi::Value val = args.getValueAtIndex(rt, i);
      if (val.isNull() || val.isUndefined()) {
        sqlite3_bind_null(stmt, idx);
      } else if (val.isBool()) {
        sqlite3_bind_int(stmt, idx, val.getBool() ? 1 : 0);
      } else if (val.isNumber()) {
        double d = val.getNumber();
        sqlite3_bind_double(stmt, idx, d);
      } else if (val.isString()) {
        std::string s = val.getString(rt).utf8(rt);
        sqlite3_bind_text(stmt, idx, s.c_str(), static_cast<int>(s.size()), SQLITE_TRANSIENT);
      } else {
        sqlite3_bind_null(stmt, idx);
      }
    }
  }

  static facebook::jsi::Object rowToObject(facebook::jsi::Runtime& rt, sqlite3_stmt* stmt) {
    facebook::jsi::Object obj(rt);
    int cols = sqlite3_column_count(stmt);
    for (int i = 0; i < cols; ++i) {
      const char* colName = sqlite3_column_name(stmt, i);
      if (!colName) continue;
      int type = sqlite3_column_type(stmt, i);
      switch (type) {
        case SQLITE_INTEGER:
          obj.setProperty(rt, colName, static_cast<double>(sqlite3_column_int64(stmt, i)));
          break;
        case SQLITE_FLOAT:
          obj.setProperty(rt, colName, sqlite3_column_double(stmt, i));
          break;
        case SQLITE_TEXT: {
          const unsigned char* txt = sqlite3_column_text(stmt, i);
          int bytes = sqlite3_column_bytes(stmt, i);
          obj.setProperty(rt, colName, txt
              ? facebook::jsi::String::createFromUtf8(rt, txt, static_cast<size_t>(bytes))
              : facebook::jsi::String::createFromUtf8(rt, ""));
          break;
        }
        default:
          obj.setProperty(rt, colName, facebook::jsi::Value::null());
          break;
      }
    }
    return obj;
  }

  facebook::jsi::Value find(facebook::jsi::Runtime& rt, const std::string& table, const std::string& id) {
    std::string key = table + "|" + id;
    if (cachedRecords_.count(key)) {
      return facebook::jsi::String::createFromUtf8(rt, id);
    }
    std::string sql = "SELECT * FROM \"" + table + "\" WHERE id == ? LIMIT 1";
    sqlite3_stmt* stmt = nullptr;
    if (sqlite3_prepare_v2(db_, sql.c_str(), -1, &stmt, nullptr) != SQLITE_OK) {
      throw std::runtime_error(std::string("SQLite find prepare failed: ") + sqlite3_errmsg(db_));
    }
    sqlite3_bind_text(stmt, 1, id.c_str(), static_cast<int>(id.size()), SQLITE_TRANSIENT);
    facebook::jsi::Value result = facebook::jsi::Value::null();
    if (sqlite3_step(stmt) == SQLITE_ROW) {
      cachedRecords_.insert(key);
      result = facebook::jsi::Value(rt, rowToObject(rt, stmt));
    }
    sqlite3_finalize(stmt);
    return result;
  }

  facebook::jsi::Value query(facebook::jsi::Runtime& rt, const std::string& table, const std::string& sql, const facebook::jsi::Array& args) {
    sqlite3_stmt* stmt = nullptr;
    if (sqlite3_prepare_v2(db_, sql.c_str(), -1, &stmt, nullptr) != SQLITE_OK) {
      throw std::runtime_error(std::string("SQLite query prepare failed: ") + sqlite3_errmsg(db_));
    }
    bindArgs(rt, stmt, args);
    std::vector<facebook::jsi::Value> rows;
    int idCol = -1;
    int cols = sqlite3_column_count(stmt);
    for (int i = 0; i < cols; ++i) {
      const char* name = sqlite3_column_name(stmt, i);
      if (name && std::string(name) == "id") {
        idCol = i;
        break;
      }
    }
    while (sqlite3_step(stmt) == SQLITE_ROW) {
      if (idCol >= 0) {
        const unsigned char* idTxt = sqlite3_column_text(stmt, idCol);
        std::string id = idTxt ? reinterpret_cast<const char*>(idTxt) : "";
        std::string key = table + "|" + id;
        if (cachedRecords_.count(key)) {
          rows.push_back(facebook::jsi::String::createFromUtf8(rt, id));
          continue;
        }
        cachedRecords_.insert(key);
      }
      rows.push_back(facebook::jsi::Value(rt, rowToObject(rt, stmt)));
    }
    sqlite3_finalize(stmt);
    facebook::jsi::Array out(rt, rows.size());
    for (size_t i = 0; i < rows.size(); ++i) {
      out.setValueAtIndex(rt, i, rows[i]);
    }
    return out;
  }

  facebook::jsi::Value queryIds(facebook::jsi::Runtime& rt, const std::string& sql, const facebook::jsi::Array& args) {
    sqlite3_stmt* stmt = nullptr;
    if (sqlite3_prepare_v2(db_, sql.c_str(), -1, &stmt, nullptr) != SQLITE_OK) {
      throw std::runtime_error(std::string("SQLite queryIds prepare failed: ") + sqlite3_errmsg(db_));
    }
    bindArgs(rt, stmt, args);
    std::vector<std::string> ids;
    while (sqlite3_step(stmt) == SQLITE_ROW) {
      const unsigned char* idTxt = sqlite3_column_text(stmt, 0);
      if (idTxt) ids.emplace_back(reinterpret_cast<const char*>(idTxt));
    }
    sqlite3_finalize(stmt);
    facebook::jsi::Array out(rt, ids.size());
    for (size_t i = 0; i < ids.size(); ++i) {
      out.setValueAtIndex(rt, i, facebook::jsi::String::createFromUtf8(rt, ids[i]));
    }
    return out;
  }

  facebook::jsi::Value unsafeQueryRaw(facebook::jsi::Runtime& rt, const std::string& sql, const facebook::jsi::Array& args) {
    sqlite3_stmt* stmt = nullptr;
    if (sqlite3_prepare_v2(db_, sql.c_str(), -1, &stmt, nullptr) != SQLITE_OK) {
      throw std::runtime_error(std::string("SQLite unsafeQueryRaw prepare failed: ") + sqlite3_errmsg(db_));
    }
    bindArgs(rt, stmt, args);
    std::vector<facebook::jsi::Value> rows;
    while (sqlite3_step(stmt) == SQLITE_ROW) {
      rows.push_back(facebook::jsi::Value(rt, rowToObject(rt, stmt)));
    }
    sqlite3_finalize(stmt);
    facebook::jsi::Array out(rt, rows.size());
    for (size_t i = 0; i < rows.size(); ++i) {
      out.setValueAtIndex(rt, i, rows[i]);
    }
    return out;
  }

  int count(facebook::jsi::Runtime& rt, const std::string& sql, const facebook::jsi::Array& args) {
    sqlite3_stmt* stmt = nullptr;
    if (sqlite3_prepare_v2(db_, sql.c_str(), -1, &stmt, nullptr) != SQLITE_OK) {
      throw std::runtime_error(std::string("SQLite count prepare failed: ") + sqlite3_errmsg(db_));
    }
    bindArgs(rt, stmt, args);
    int n = 0;
    if (sqlite3_step(stmt) == SQLITE_ROW) {
      n = sqlite3_column_int(stmt, 0);
    }
    sqlite3_finalize(stmt);
    return n;
  }

  void batch(facebook::jsi::Runtime& rt, const facebook::jsi::Array& operations) {
    executeMultiple("BEGIN EXCLUSIVE;");
    std::vector<std::string> added;
    std::vector<std::string> removed;
    try {
      size_t opCount = operations.size(rt);
      for (size_t i = 0; i < opCount; ++i) {
        auto op = operations.getValueAtIndex(rt, i).getObject(rt).getArray(rt);
        int cacheBehavior = static_cast<int>(op.getValueAtIndex(rt, 0).getNumber());
        std::string table = cacheBehavior != 0 ? op.getValueAtIndex(rt, 1).getString(rt).utf8(rt) : "";
        std::string sql = op.getValueAtIndex(rt, 2).getString(rt).utf8(rt);
        auto argBatches = op.getValueAtIndex(rt, 3).getObject(rt).getArray(rt);
        size_t batchCount = argBatches.size(rt);
        for (size_t j = 0; j < batchCount; ++j) {
          auto args = argBatches.getValueAtIndex(rt, j).getObject(rt).getArray(rt);
          sqlite3_stmt* stmt = nullptr;
          if (sqlite3_prepare_v2(db_, sql.c_str(), -1, &stmt, nullptr) != SQLITE_OK) {
            throw std::runtime_error(std::string("SQLite batch prepare failed: ") + sqlite3_errmsg(db_));
          }
          bindArgs(rt, stmt, args);
          int rc = sqlite3_step(stmt);
          sqlite3_finalize(stmt);
          if (rc != SQLITE_DONE && rc != SQLITE_ROW) {
            throw std::runtime_error(std::string("SQLite batch step failed: ") + sqlite3_errmsg(db_));
          }
          if (cacheBehavior != 0 && args.size(rt) > 0 && args.getValueAtIndex(rt, 0).isString()) {
            std::string key = table + "|" + args.getValueAtIndex(rt, 0).getString(rt).utf8(rt);
            if (cacheBehavior == 1) added.push_back(key);
            else if (cacheBehavior == -1) removed.push_back(key);
          }
        }
      }
      executeMultiple("COMMIT;");
    } catch (...) {
      sqlite3_exec(db_, "ROLLBACK;", nullptr, nullptr, nullptr);
      throw;
    }
    for (const auto& k : added) cachedRecords_.insert(k);
    for (const auto& k : removed) cachedRecords_.erase(k);
  }

  facebook::jsi::Value getLocal(facebook::jsi::Runtime& rt, const std::string& key) {
    sqlite3_stmt* stmt = nullptr;
    if (sqlite3_prepare_v2(db_, "SELECT value FROM local_storage WHERE key == ? LIMIT 1", -1, &stmt, nullptr) != SQLITE_OK) {
      return facebook::jsi::Value::null();
    }
    sqlite3_bind_text(stmt, 1, key.c_str(), static_cast<int>(key.size()), SQLITE_TRANSIENT);
    facebook::jsi::Value result = facebook::jsi::Value::null();
    if (sqlite3_step(stmt) == SQLITE_ROW) {
      const unsigned char* val = sqlite3_column_text(stmt, 0);
      int bytes = sqlite3_column_bytes(stmt, 0);
      if (val) {
        result = facebook::jsi::String::createFromUtf8(rt, val, static_cast<size_t>(bytes));
      }
    }
    sqlite3_finalize(stmt);
    return result;
  }

 private:
  sqlite3* db_ = nullptr;
  bool initialized_ = false;
  std::unordered_set<std::string> cachedRecords_;
};

inline void installWatermelonJsi(facebook::jsi::Runtime& rt, const std::string& storageDir) {
  auto global = rt.global();
  if (global.hasProperty(rt, "nativeWatermelonCreateAdapter")) {
    return;
  }
  global.setProperty(
      rt,
      "nativeWatermelonCreateAdapter",
      facebook::jsi::Function::createFromHostFunction(
          rt,
          facebook::jsi::PropNameID::forAscii(rt, "nativeWatermelonCreateAdapter"),
          2,
          [storageDir](facebook::jsi::Runtime& rt,
                       const facebook::jsi::Value&,
                       const facebook::jsi::Value* args,
                       size_t count) -> facebook::jsi::Value {
            std::string dbName = count >= 1 && args[0].isString() ? args[0].getString(rt).utf8(rt) : "default";
            auto database = std::make_shared<WatermelonSqliteDb>(dbName, storageDir);
            facebook::jsi::Object adapter(rt);
            adapter.setProperty(rt, "database", facebook::jsi::Object::createFromHostObject(rt, database));

            auto addFn = [&](const char* name, unsigned int arity, auto fn) {
              adapter.setProperty(
                  rt,
                  name,
                  facebook::jsi::Function::createFromHostFunction(
                      rt,
                      facebook::jsi::PropNameID::forAscii(rt, name),
                      arity,
                      [fn](facebook::jsi::Runtime& rt,
                           const facebook::jsi::Value&,
                           const facebook::jsi::Value* args,
                           size_t count) -> facebook::jsi::Value {
                        try {
                          return fn(rt, args, count);
                        } catch (const std::exception& e) {
                          throw facebook::jsi::JSError(rt, e.what());
                        }
                      }));
            };

            addFn("initialize", 2, [database](facebook::jsi::Runtime& rt, const facebook::jsi::Value* args, size_t count) {
              int expectedVersion = count >= 2 && args[1].isNumber() ? static_cast<int>(args[1].getNumber()) : 1;
              int dbVer = database->getUserVersion();
              facebook::jsi::Object res(rt);
              if (dbVer == expectedVersion) {
                database->setInitialized(true);
                res.setProperty(rt, "code", facebook::jsi::String::createFromUtf8(rt, "ok"));
              } else if (dbVer == 0 || dbVer > expectedVersion) {
                res.setProperty(rt, "code", facebook::jsi::String::createFromUtf8(rt, "schema_needed"));
              } else {
                res.setProperty(rt, "code", facebook::jsi::String::createFromUtf8(rt, "migrations_needed"));
                res.setProperty(rt, "databaseVersion", dbVer);
              }
              return facebook::jsi::Value(rt, res);
            });

            addFn("setUpWithSchema", 3, [database](facebook::jsi::Runtime& rt, const facebook::jsi::Value* args, size_t count) {
              std::string schema = count >= 2 && args[1].isString() ? args[1].getString(rt).utf8(rt) : "";
              int version = count >= 3 && args[2].isNumber() ? static_cast<int>(args[2].getNumber()) : 1;
              database->unsafeResetDatabase(schema, version);
              return facebook::jsi::Value::undefined();
            });

            addFn("setUpWithMigrations", 4, [database](facebook::jsi::Runtime& rt, const facebook::jsi::Value* args, size_t count) {
              std::string sql = count >= 2 && args[1].isString() ? args[1].getString(rt).utf8(rt) : "";
              int toVersion = count >= 4 && args[3].isNumber() ? static_cast<int>(args[3].getNumber()) : 1;
              database->migrate(sql, toVersion);
              return facebook::jsi::Value::undefined();
            });

            addFn("find", 2, [database](facebook::jsi::Runtime& rt, const facebook::jsi::Value* args, size_t) {
              return database->find(rt, args[0].getString(rt).utf8(rt), args[1].getString(rt).utf8(rt));
            });

            addFn("query", 3, [database](facebook::jsi::Runtime& rt, const facebook::jsi::Value* args, size_t) {
              return database->query(
                  rt,
                  args[0].getString(rt).utf8(rt),
                  args[1].getString(rt).utf8(rt),
                  args[2].getObject(rt).getArray(rt));
            });

            addFn("queryIds", 2, [database](facebook::jsi::Runtime& rt, const facebook::jsi::Value* args, size_t) {
              return database->queryIds(
                  rt,
                  args[0].getString(rt).utf8(rt),
                  args[1].getObject(rt).getArray(rt));
            });

            addFn("unsafeQueryRaw", 2, [database](facebook::jsi::Runtime& rt, const facebook::jsi::Value* args, size_t) {
              return database->unsafeQueryRaw(
                  rt,
                  args[0].getString(rt).utf8(rt),
                  args[1].getObject(rt).getArray(rt));
            });

            addFn("count", 2, [database](facebook::jsi::Runtime& rt, const facebook::jsi::Value* args, size_t) {
              return facebook::jsi::Value(database->count(
                  rt,
                  args[0].getString(rt).utf8(rt),
                  args[1].getObject(rt).getArray(rt)));
            });

            addFn("batch", 1, [database](facebook::jsi::Runtime& rt, const facebook::jsi::Value* args, size_t) {
              database->batch(rt, args[0].getObject(rt).getArray(rt));
              return facebook::jsi::Value::undefined();
            });

            addFn("batchJSON", 1, [database](facebook::jsi::Runtime& rt, const facebook::jsi::Value* args, size_t) {
              auto jsonObj = rt.global().getPropertyAsObject(rt, "JSON");
              auto parsed = jsonObj.getPropertyAsFunction(rt, "parse").callWithThis(rt, jsonObj, args[0]);
              database->batch(rt, parsed.getObject(rt).getArray(rt));
              return facebook::jsi::Value::undefined();
            });

            addFn("getLocal", 1, [database](facebook::jsi::Runtime& rt, const facebook::jsi::Value* args, size_t) {
              return database->getLocal(rt, args[0].getString(rt).utf8(rt));
            });

            addFn("unsafeResetDatabase", 2, [database](facebook::jsi::Runtime& rt, const facebook::jsi::Value* args, size_t) {
              database->unsafeResetDatabase(
                  args[0].getString(rt).utf8(rt),
                  static_cast<int>(args[1].getNumber()));
              return facebook::jsi::Value::undefined();
            });

            addFn("unsafeExecuteMultiple", 1, [database](facebook::jsi::Runtime& rt, const facebook::jsi::Value* args, size_t) {
              database->executeMultiple(args[0].getString(rt).utf8(rt));
              return facebook::jsi::Value::undefined();
            });

            addFn("unsafeClose", 0, [database](facebook::jsi::Runtime&, const facebook::jsi::Value*, size_t) {
              database->close();
              return facebook::jsi::Value::undefined();
            });

            return facebook::jsi::Value(rt, adapter);
          }));
}

} // namespace openpeach
