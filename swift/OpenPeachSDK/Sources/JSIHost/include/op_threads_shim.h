#ifndef OPENPEACH_THREADS_SHIM_H
#define OPENPEACH_THREADS_SHIM_H

/*
 * Single-threaded WASI C++ `<mutex>` / `<shared_mutex>` compatibility shim.
 *
 * SwiftWasm's bundled `WASI.sdk` libc++ is compiled with `_LIBCPP_HAS_THREADS=0`,
 * which still provides `lock_guard`, `unique_lock`, `scoped_lock`, and tag types
 * in `std::__2`, while omitting `mutex`, `recursive_mutex`, `shared_mutex`,
 * `shared_lock`, `once_flag`, and `call_once`. Since WASI wasm32 executes
 * single-threaded in a worker, these no-op definitions inside libc++'s inline
 * std namespace unblock ReactCommon and C++ JSI sources cleanly.
 */

#ifdef __cplusplus

#include <__config>

#if defined(_LIBCPP_HAS_NO_THREADS) || (defined(_LIBCPP_HAS_THREADS) && !_LIBCPP_HAS_THREADS)

#include <__mutex/lock_guard.h>
#include <__mutex/tag_types.h>
#include <__mutex/unique_lock.h>
#include <utility>

_LIBCPP_BEGIN_NAMESPACE_STD

class mutex {
public:
    constexpr mutex() noexcept = default;
    mutex(const mutex &) = delete;
    mutex &operator=(const mutex &) = delete;
    void lock() noexcept {}
    bool try_lock() noexcept { return true; }
    void unlock() noexcept {}
};

class recursive_mutex {
public:
    constexpr recursive_mutex() noexcept = default;
    recursive_mutex(const recursive_mutex &) = delete;
    recursive_mutex &operator=(const recursive_mutex &) = delete;
    void lock() noexcept {}
    bool try_lock() noexcept { return true; }
    void unlock() noexcept {}
};

class shared_mutex {
public:
    constexpr shared_mutex() noexcept = default;
    shared_mutex(const shared_mutex &) = delete;
    shared_mutex &operator=(const shared_mutex &) = delete;
    void lock() noexcept {}
    bool try_lock() noexcept { return true; }
    void unlock() noexcept {}
    void lock_shared() noexcept {}
    bool try_lock_shared() noexcept { return true; }
    void unlock_shared() noexcept {}
};

class timed_mutex : public mutex {
public:
    template <class Rep, class Period>
    bool try_lock_for(const void *) noexcept { return true; }
};

template <class Mutex>
class shared_lock {
public:
    using mutex_type = Mutex;
    shared_lock() noexcept : m_(nullptr), owns_(false) {}
    explicit shared_lock(mutex_type &m) : m_(&m), owns_(true) { m_->lock_shared(); }
    shared_lock(mutex_type &m, defer_lock_t) noexcept : m_(&m), owns_(false) {}
    shared_lock(mutex_type &m, try_to_lock_t) : m_(&m), owns_(m_->try_lock_shared()) {}
    shared_lock(mutex_type &m, adopt_lock_t) noexcept : m_(&m), owns_(true) {}
    shared_lock(shared_lock &&other) noexcept : m_(other.m_), owns_(other.owns_) {
        other.m_ = nullptr;
        other.owns_ = false;
    }
    shared_lock &operator=(shared_lock &&other) noexcept {
        if (this != &other) {
            if (owns_ && m_) m_->unlock_shared();
            m_ = other.m_;
            owns_ = other.owns_;
            other.m_ = nullptr;
            other.owns_ = false;
        }
        return *this;
    }
    ~shared_lock() { if (owns_ && m_) m_->unlock_shared(); }
    void lock() { if (m_ && !owns_) { m_->lock_shared(); owns_ = true; } }
    void unlock() { if (m_ && owns_) { m_->unlock_shared(); owns_ = false; } }
    bool owns_lock() const noexcept { return owns_; }
    explicit operator bool() const noexcept { return owns_; }
    mutex_type *mutex() const noexcept { return m_; }
private:
    mutex_type *m_;
    bool owns_;
};

_LIBCPP_END_NAMESPACE_STD

#endif /* _LIBCPP_HAS_NO_THREADS */
#endif /* __cplusplus */

#endif /* OPENPEACH_THREADS_SHIM_H */
