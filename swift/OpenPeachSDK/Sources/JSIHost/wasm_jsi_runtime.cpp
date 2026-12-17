/*
 * OpenPeach Wasm JSI Host Runtime
 *
 * Implements Decision D5 = (a): C++ `WasmJSIRuntime` bridging upstream React
 * Native JS running in the host JS VM (V8 / JavaScriptCore) over synchronous
 * wasm host imports (`op_jsi` module), with `nativeFabricUIManager`
 * (`createNode`, `cloneNode`, `appendChild`, `completeRoot`) and
 * `__turboModuleProxy` hooks.
 */

#include "include/op_threads_shim.h"
#include "include/op_jsi_host.h"

#include <cstdlib>
#include <cstring>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

namespace openpeach::jsi {

class WasmJSIRuntime;

/* RAII handle wrapper over host JS handle table */
class Handle {
public:
    Handle() noexcept : id_(OP_JSI_HANDLE_UNDEFINED), owned_(false) {}
    explicit Handle(int32_t id, bool owned = true) noexcept
        : id_(id), owned_(owned && id >= 5) {}

    Handle(const Handle &) = delete;
    Handle &operator=(const Handle &) = delete;

    Handle(Handle &&other) noexcept : id_(other.id_), owned_(other.owned_) {
        other.id_ = OP_JSI_HANDLE_UNDEFINED;
        other.owned_ = false;
    }

    Handle &operator=(Handle &&other) noexcept {
        if (this != &other) {
            reset();
            id_ = other.id_;
            owned_ = other.owned_;
            other.id_ = OP_JSI_HANDLE_UNDEFINED;
            other.owned_ = false;
        }
        return *this;
    }

    ~Handle() { reset(); }

    void reset() noexcept {
        if (owned_ && id_ >= 5) {
            op_jsi_release_handle(id_);
        }
        id_ = OP_JSI_HANDLE_UNDEFINED;
        owned_ = false;
    }

    int32_t id() const noexcept { return id_; }

    /* Transfer ownership of the handle ID across the Wasm boundary back to JS. */
    int32_t release() noexcept {
        int32_t out = id_;
        id_ = OP_JSI_HANDLE_UNDEFINED;
        owned_ = false;
        return out;
    }

private:
    int32_t id_;
    bool owned_;
};

class HostObject {
public:
    virtual ~HostObject() = default;
    virtual int32_t get(WasmJSIRuntime &rt, const std::string &name) = 0;
    virtual void set(WasmJSIRuntime &rt, const std::string &name, int32_t valueHandle) {
        (void)rt;
        (void)name;
        (void)valueHandle;
    }
};

using HostFunctionType = std::function<int32_t(
    WasmJSIRuntime &rt,
    int32_t thisHandle,
    const int32_t *args,
    int32_t argc)>;

/* Lightweight ShadowNode record tracked by Fabric UIManager bridge */
struct FabricShadowNode {
    int32_t tag = 0;
    int32_t surfaceId = 0;
    std::string viewName;
    double opacity = 1.0;
    double width = 0.0;
    double height = 0.0;
    std::vector<int32_t> childTags;
    bool isViewKind = true;
};

class FabricNodeHostObject final : public HostObject {
public:
    explicit FabricNodeHostObject(std::shared_ptr<FabricShadowNode> node)
        : node_(std::move(node)) {}

    const std::shared_ptr<FabricShadowNode> &node() const noexcept { return node_; }

    int32_t get(WasmJSIRuntime &rt, const std::string &name) override;

private:
    std::shared_ptr<FabricShadowNode> node_;
};

class WasmJSIRuntime {
public:
    WasmJSIRuntime() = default;
    ~WasmJSIRuntime() = default;

    /* Primitive value constructors */
    int32_t makeUndefined() const { return op_jsi_make_undefined(); }
    int32_t makeNull() const { return op_jsi_make_null(); }
    int32_t makeBool(bool v) const { return op_jsi_make_bool(v ? 1 : 0); }
    int32_t makeNumber(double v) const { return op_jsi_make_number(v); }
    int32_t makeString(const std::string &s) const {
        return op_jsi_make_string(s.data(), static_cast<int32_t>(s.size()));
    }
    int32_t makeObject() const { return op_jsi_make_object(); }

    /* Primitive value readers */
    int32_t valueKind(int32_t h) const { return op_jsi_value_kind(h); }
    bool getBool(int32_t h) const { return op_jsi_get_bool(h) != 0; }
    double getNumber(int32_t h) const { return op_jsi_get_number(h); }

    std::string getString(int32_t h) const {
        int32_t len = op_jsi_get_string_len(h);
        if (len <= 0) return {};
        std::string out(static_cast<size_t>(len), '\0');
        int32_t written = op_jsi_get_string_utf8(h, out.data(), len);
        if (written >= 0 && written < len) {
            out.resize(static_cast<size_t>(written));
        }
        return out;
    }

    /* Object property access */
    Handle getProperty(int32_t objHandle, const std::string &name) const {
        int32_t h = op_jsi_get_property(objHandle, name.data(), static_cast<int32_t>(name.size()));
        return Handle(h, true);
    }

    void setProperty(int32_t objHandle, const std::string &name, int32_t valHandle) const {
        op_jsi_set_property(objHandle, name.data(), static_cast<int32_t>(name.size()), valHandle);
    }

    bool hasProperty(int32_t objHandle, const std::string &name) const {
        return op_jsi_has_property(objHandle, name.data(), static_cast<int32_t>(name.size())) != 0;
    }

    Handle call(int32_t fnHandle, int32_t thisHandle, const std::vector<int32_t> &args) const {
        int32_t h = op_jsi_call(
            fnHandle,
            thisHandle,
            args.empty() ? nullptr : args.data(),
            static_cast<int32_t>(args.size()));
        return Handle(h, true);
    }

    /* HostFunction & HostObject registration */
    Handle createHostFunction(const std::string &name, int32_t paramCount, HostFunctionType fn) {
        std::lock_guard<std::mutex> lock(mutex_);
        int32_t id = nextHostFnId_++;
        hostFunctions_.emplace(id, std::move(fn));
        int32_t h = op_jsi_create_host_function(id, name.data(), static_cast<int32_t>(name.size()), paramCount);
        return Handle(h, true);
    }

    Handle createHostObject(std::shared_ptr<HostObject> obj) {
        std::lock_guard<std::mutex> lock(mutex_);
        int32_t id = nextHostObjId_++;
        hostObjects_.emplace(id, std::move(obj));
        int32_t h = op_jsi_create_host_object(id);
        return Handle(h, true);
    }

    int32_t invokeHostFunction(int32_t id, int32_t thisHandle, const int32_t *args, int32_t argc) {
        HostFunctionType fn;
        {
            std::lock_guard<std::mutex> lock(mutex_);
            auto it = hostFunctions_.find(id);
            if (it == hostFunctions_.end()) return OP_JSI_HANDLE_UNDEFINED;
            fn = it->second;
        }
        return fn(*this, thisHandle, args, argc);
    }

    int32_t getHostObjectProperty(int32_t id, const std::string &name) {
        std::shared_ptr<HostObject> obj;
        {
            std::lock_guard<std::mutex> lock(mutex_);
            auto it = hostObjects_.find(id);
            if (it == hostObjects_.end()) return OP_JSI_HANDLE_UNDEFINED;
            obj = it->second;
        }
        return obj->get(*this, name);
    }

    void setHostObjectProperty(int32_t id, const std::string &name, int32_t valueHandle) {
        std::shared_ptr<HostObject> obj;
        {
            std::lock_guard<std::mutex> lock(mutex_);
            auto it = hostObjects_.find(id);
            if (it == hostObjects_.end()) return;
            obj = it->second;
        }
        obj->set(*this, name, valueHandle);
    }

    void releaseHostObject(int32_t id) {
        std::lock_guard<std::mutex> lock(mutex_);
        hostObjects_.erase(id);
    }

    void releaseHostFunction(int32_t id) {
        std::lock_guard<std::mutex> lock(mutex_);
        hostFunctions_.erase(id);
    }

    /* Install nativeFabricUIManager & __turboModuleProxy onto globalThis */
    void installReactNativeBindings() {
        int32_t globalHandle = op_jsi_global();

        /* 1. nativeFabricUIManager */
        Handle uiManager(makeObject(), true);

        Handle createNodeFn = createHostFunction(
            "createNode",
            5,
            [](WasmJSIRuntime &rt, int32_t, const int32_t *args, int32_t argc) -> int32_t {
                auto node = std::make_shared<FabricShadowNode>();
                if (argc >= 1) node->tag = static_cast<int32_t>(rt.getNumber(args[0]));
                if (argc >= 2) node->viewName = rt.getString(args[1]);
                if (argc >= 3) node->surfaceId = static_cast<int32_t>(rt.getNumber(args[2]));
                if (argc >= 4 && rt.valueKind(args[3]) == OP_JSI_KIND_OBJECT) {
                    int32_t props = args[3];
                    if (rt.hasProperty(props, "opacity")) {
                        Handle v = rt.getProperty(props, "opacity");
                        if (rt.valueKind(v.id()) == OP_JSI_KIND_NUMBER) {
                            node->opacity = rt.getNumber(v.id());
                        }
                    }
                    if (rt.hasProperty(props, "width")) {
                        Handle v = rt.getProperty(props, "width");
                        if (rt.valueKind(v.id()) == OP_JSI_KIND_NUMBER) {
                            node->width = rt.getNumber(v.id());
                        }
                    }
                    if (rt.hasProperty(props, "height")) {
                        Handle v = rt.getProperty(props, "height");
                        if (rt.valueKind(v.id()) == OP_JSI_KIND_NUMBER) {
                            node->height = rt.getNumber(v.id());
                        }
                    }
                }
                rt.registerFabricNode(node);
                Handle ho = rt.createHostObject(std::make_shared<FabricNodeHostObject>(node));
                return ho.release();
            });
        setProperty(uiManager.id(), "createNode", createNodeFn.id());

        Handle cloneNodeFn = createHostFunction(
            "cloneNode",
            1,
            [](WasmJSIRuntime &rt, int32_t, const int32_t *args, int32_t argc) -> int32_t {
                if (argc < 1) return OP_JSI_HANDLE_NULL;
                Handle tagProp = rt.getProperty(args[0], "tag");
                int32_t tag = static_cast<int32_t>(rt.getNumber(tagProp.id()));
                auto existing = rt.findFabricNode(tag);
                auto cloned = existing
                    ? std::make_shared<FabricShadowNode>(*existing)
                    : std::make_shared<FabricShadowNode>();
                rt.registerFabricNode(cloned);
                Handle ho = rt.createHostObject(std::make_shared<FabricNodeHostObject>(cloned));
                return ho.release();
            });
        setProperty(uiManager.id(), "cloneNode", cloneNodeFn.id());

        Handle appendChildFn = createHostFunction(
            "appendChild",
            2,
            [](WasmJSIRuntime &rt, int32_t, const int32_t *args, int32_t argc) -> int32_t {
                if (argc < 2) return OP_JSI_HANDLE_UNDEFINED;
                Handle parentTagH = rt.getProperty(args[0], "tag");
                Handle childTagH = rt.getProperty(args[1], "tag");
                int32_t parentTag = static_cast<int32_t>(rt.getNumber(parentTagH.id()));
                int32_t childTag = static_cast<int32_t>(rt.getNumber(childTagH.id()));
                auto parent = rt.findFabricNode(parentTag);
                if (parent) {
                    parent->childTags.push_back(childTag);
                }
                return OP_JSI_HANDLE_UNDEFINED;
            });
        setProperty(uiManager.id(), "appendChild", appendChildFn.id());

        Handle completeRootFn = createHostFunction(
            "completeRoot",
            2,
            [](WasmJSIRuntime &rt, int32_t, const int32_t *args, int32_t argc) -> int32_t {
                int32_t surfaceId = (argc >= 1) ? static_cast<int32_t>(rt.getNumber(args[0])) : 0;
                rt.recordRootCommit(surfaceId);
                return OP_JSI_HANDLE_UNDEFINED;
            });
        setProperty(uiManager.id(), "completeRoot", completeRootFn.id());

        setProperty(globalHandle, "nativeFabricUIManager", uiManager.id());

        /* 2. __turboModuleProxy */
        Handle turboProxyFn = createHostFunction(
            "__turboModuleProxy",
            1,
            [](WasmJSIRuntime &rt, int32_t, const int32_t *args, int32_t argc) -> int32_t {
                if (argc < 1) return OP_JSI_HANDLE_NULL;
                std::string moduleName = rt.getString(args[0]);
                return rt.resolveTurboModule(moduleName);
            });
        setProperty(globalHandle, "__turboModuleProxy", turboProxyFn.id());
    }

    void registerFabricNode(const std::shared_ptr<FabricShadowNode> &node) {
        std::lock_guard<std::mutex> lock(mutex_);
        fabricNodes_[node->tag] = node;
    }

    std::shared_ptr<FabricShadowNode> findFabricNode(int32_t tag) {
        std::lock_guard<std::mutex> lock(mutex_);
        auto it = fabricNodes_.find(tag);
        return it == fabricNodes_.end() ? nullptr : it->second;
    }

    void recordRootCommit(int32_t surfaceId) {
        std::lock_guard<std::mutex> lock(mutex_);
        lastCommittedSurfaceId_ = surfaceId;
        rootCommits_++;
    }

    int32_t fabricNodeCount() const {
        std::lock_guard<std::mutex> lock(mutex_);
        return static_cast<int32_t>(fabricNodes_.size());
    }

    int32_t fabricRootCommits() const {
        std::lock_guard<std::mutex> lock(mutex_);
        return rootCommits_;
    }

    void registerTurboModuleFactory(const std::string &name, HostFunctionType factory) {
        std::lock_guard<std::mutex> lock(mutex_);
        turboModuleFactories_[name] = std::move(factory);
    }

    int32_t resolveTurboModule(const std::string &name) {
        HostFunctionType factory;
        {
            std::lock_guard<std::mutex> lock(mutex_);
            auto it = turboModuleFactories_.find(name);
            if (it == turboModuleFactories_.end()) {
                return OP_JSI_HANDLE_NULL;
            }
            factory = it->second;
        }
        return factory(*this, OP_JSI_HANDLE_UNDEFINED, nullptr, 0);
    }

private:
    mutable std::mutex mutex_;
    int32_t nextHostFnId_ = 1;
    int32_t nextHostObjId_ = 1;
    std::unordered_map<int32_t, HostFunctionType> hostFunctions_;
    std::unordered_map<int32_t, std::shared_ptr<HostObject>> hostObjects_;
    std::unordered_map<int32_t, std::shared_ptr<FabricShadowNode>> fabricNodes_;
    std::unordered_map<std::string, HostFunctionType> turboModuleFactories_;
    int32_t rootCommits_ = 0;
    int32_t lastCommittedSurfaceId_ = 0;
};

int32_t FabricNodeHostObject::get(WasmJSIRuntime &rt, const std::string &name) {
    if (!node_) return OP_JSI_HANDLE_UNDEFINED;
    if (name == "tag") return rt.makeNumber(static_cast<double>(node_->tag));
    if (name == "surfaceId") return rt.makeNumber(static_cast<double>(node_->surfaceId));
    if (name == "viewName") return rt.makeString(node_->viewName);
    if (name == "opacity") return rt.makeNumber(node_->opacity);
    if (name == "width") return rt.makeNumber(node_->width);
    if (name == "height") return rt.makeNumber(node_->height);
    if (name == "childCount") return rt.makeNumber(static_cast<double>(node_->childTags.size()));
    if (name == "isViewKind") return rt.makeBool(node_->isViewKind);
    return OP_JSI_HANDLE_UNDEFINED;
}

static WasmJSIRuntime &singletonRuntime() {
    static WasmJSIRuntime instance;
    return instance;
}

} // namespace openpeach::jsi

/* ============================================================================
 * C ABI Wasm Exports
 * ============================================================================ */

extern "C" {

int32_t op_jsi_init(void) {
    auto &rt = openpeach::jsi::singletonRuntime();
    rt.installReactNativeBindings();
    return 1;
}

void *op_jsi_alloc(int32_t size) {
    if (size <= 0) return nullptr;
    return std::malloc(static_cast<size_t>(size));
}

void op_jsi_free(void *ptr) {
    std::free(ptr);
}

int32_t op_jsi_invoke_host_function(
    int32_t host_fn_id,
    int32_t this_handle,
    const int32_t *arg_handles,
    int32_t argc) {
    return openpeach::jsi::singletonRuntime().invokeHostFunction(
        host_fn_id, this_handle, arg_handles, argc);
}

int32_t op_jsi_host_object_get(int32_t host_obj_id, const char *name, int32_t name_len) {
    std::string propName(name ? name : "", name_len > 0 ? static_cast<size_t>(name_len) : 0);
    return openpeach::jsi::singletonRuntime().getHostObjectProperty(host_obj_id, propName);
}

void op_jsi_host_object_set(
    int32_t host_obj_id,
    const char *name,
    int32_t name_len,
    int32_t val_handle) {
    std::string propName(name ? name : "", name_len > 0 ? static_cast<size_t>(name_len) : 0);
    openpeach::jsi::singletonRuntime().setHostObjectProperty(host_obj_id, propName, val_handle);
}

void op_jsi_release_host_object(int32_t host_obj_id) {
    openpeach::jsi::singletonRuntime().releaseHostObject(host_obj_id);
}

void op_jsi_release_host_function(int32_t host_fn_id) {
    openpeach::jsi::singletonRuntime().releaseHostFunction(host_fn_id);
}

int32_t op_jsi_fabric_node_count(void) {
    return openpeach::jsi::singletonRuntime().fabricNodeCount();
}

int32_t op_jsi_fabric_root_commits(void) {
    return openpeach::jsi::singletonRuntime().fabricRootCommits();
}

} // extern "C"
