#[tauri::command]
fn greet(name: String) -> String {
    format!("Hello, {}! From Rust v1.", name)
}

#[tauri::command]
pub fn add(a: i32, b: i32) -> i32 {
    a + b
}

pub fn run() {
    let _ = tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![greet, add]);
}
