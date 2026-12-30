//! A library with one function for each way a C interface passes data.

use std::ffi::{c_char, c_void, CStr, CString};
use std::sync::{Arc, Mutex};

type Hear = extern "C" fn(*mut c_void, *const c_char);

#[derive(Clone, Copy)]
struct Listener {
    hear: Hear,
    context: usize,
}

impl Listener {
    fn tell(self, said: &str) {
        let said = CString::new(said).unwrap();
        (self.hear)(self.context as *mut c_void, said.as_ptr());
    }
}

pub struct Tally {
    home: String,
    listener: Listener,
    numbers: Arc<Mutex<Vec<i32>>>,
}

impl Tally {
    fn total(&self) -> i64 {
        self.numbers.lock().unwrap().iter().map(|&number| i64::from(number)).sum()
    }
}

#[repr(C)]
pub struct Seen {
    total: i64,
    numbers: *const i32,
    count: usize,
    is_even: bool,
    mean: f64,
    label: *const c_char,
}

#[no_mangle]
pub unsafe extern "C" fn tally_start(home: *const c_char, hear: Hear, context: *mut c_void) -> *mut Tally {
    let home = CStr::from_ptr(home).to_str().unwrap().to_owned();
    let listener = Listener { hear, context: context as usize };
    Box::into_raw(Box::new(Tally { home, listener, numbers: Arc::default() }))
}

#[no_mangle]
pub unsafe extern "C" fn tally_free(tally: *mut Tally) {
    drop(Box::from_raw(tally));
}

#[no_mangle]
pub unsafe extern "C" fn tally_add(tally: *const Tally, numbers: *const i32, count: usize) -> i64 {
    let added = std::slice::from_raw_parts(numbers, count);
    (*tally).numbers.lock().unwrap().extend_from_slice(added);
    (*tally).total()
}

/// Calls back before it returns.
#[no_mangle]
pub unsafe extern "C" fn tally_describe(tally: *const Tally, hear: Hear, context: *mut c_void) {
    let tally = &*tally;
    Listener { hear, context: context as usize }.tell(&format!("{} at {}", tally.total(), tally.home));
}

/// Calls back on a thread of its own, some time after it returned. WASI has no threads.
#[no_mangle]
pub unsafe extern "C" fn tally_describe_later(tally: *const Tally) {
    let listener = (*tally).listener;
    let total = (*tally).total();
    let describe = move || {
        for part in ["first", "second"] {
            listener.tell(&format!("{part} {total} \u{2713}"));
        }
    };
    if cfg!(target_family = "wasm") {
        describe();
    } else {
        std::thread::spawn(describe);
    }
}

/// Returns what the callback made of the numbers.
#[no_mangle]
pub unsafe extern "C" fn tally_judge(
    tally: *const Tally,
    judge: extern "C" fn(*mut c_void, *const Seen) -> i32,
    context: *mut c_void,
) -> i32 {
    let numbers = (*tally).numbers.lock().unwrap().clone();
    let total = (*tally).total();
    let seen = Seen {
        total,
        numbers: numbers.as_ptr(),
        count: numbers.len(),
        is_even: total % 2 == 0,
        mean: total as f64 / numbers.len() as f64,
        label: c"numbers".as_ptr(),
    };
    judge(context, &seen)
}

#[no_mangle]
pub unsafe extern "C" fn tally_range(tally: *const Tally, low: *mut i32, high: *mut i32) -> bool {
    let numbers = (*tally).numbers.lock().unwrap();
    let (Some(&least), Some(&most)) = (numbers.iter().min(), numbers.iter().max()) else {
        return false;
    };
    *low = least;
    *high = most;
    true
}

#[no_mangle]
pub unsafe extern "C" fn tally_scale(samples: *mut f32, count: usize, by: f32) {
    for sample in std::slice::from_raw_parts_mut(samples, count) {
        *sample *= by;
    }
}

#[no_mangle]
pub unsafe extern "C" fn tally_copy_name(tally: *const Tally) -> *mut c_char {
    CString::new(format!("tally of {}", (*tally).total())).unwrap().into_raw()
}

#[no_mangle]
pub unsafe extern "C" fn tally_free_name(name: *mut c_char) {
    drop(CString::from_raw(name));
}

#[no_mangle]
pub unsafe extern "C" fn tally_print(tally: *const Tally, text: *mut u8) {
    let said = CString::new((*tally).total().to_string()).unwrap();
    text.copy_from_nonoverlapping(said.as_ptr().cast(), said.as_bytes_with_nul().len());
}
