//! Native macOS Core Audio Process Tap engine for AudioRouter.
//! Exposed to TSX as `AudioEngine` from `"audiorouter-native"`.

use nsh_core::prelude::*;

#[cfg(target_os = "macos")]
mod macos {
    use std::ffi::{CStr, CString};
    use std::os::raw::{c_char, c_double, c_int, c_uint};

    unsafe extern "C" {
        fn ar_free_string(ptr: *mut c_char);
        fn ar_is_supported() -> c_int;
        fn ar_list_devices_json() -> *mut c_char;
        fn ar_list_apps_json() -> *mut c_char;
        fn ar_set_default_device_json(device_uid: *const c_char) -> *mut c_char;
        fn ar_set_app_route_json(
            app_key: *const c_char,
            pid: c_int,
            bundle_id: *const c_char,
            device_uid: *const c_char,
            volume: c_double,
            muted: c_int,
        ) -> *mut c_char;
        fn ar_set_app_volume(app_key: *const c_char, volume: c_double, muted: c_int) -> c_int;
        fn ar_clear_all_routes() -> c_uint;
        fn ar_open_privacy_settings() -> c_int;
    }

    fn take_c_string(ptr: *mut c_char, fallback: &str) -> String {
        if ptr.is_null() {
            return fallback.to_owned();
        }
        let s = unsafe { CStr::from_ptr(ptr) }
            .to_string_lossy()
            .into_owned();
        unsafe { ar_free_string(ptr) };
        s
    }

    pub fn is_supported() -> bool {
        unsafe { ar_is_supported() != 0 }
    }

    pub fn list_devices_json() -> String {
        take_c_string(unsafe { ar_list_devices_json() }, "[]")
    }

    pub fn list_apps_json() -> String {
        take_c_string(unsafe { ar_list_apps_json() }, "[]")
    }

    pub fn set_default_device_json(device_uid: &str) -> String {
        let Ok(c_uid) = CString::new(device_uid) else {
            return r#"{"ok":false,"error":"Invalid device UID"}"#.to_owned();
        };
        take_c_string(
            unsafe { ar_set_default_device_json(c_uid.as_ptr()) },
            r#"{"ok":false,"error":"Unknown error"}"#,
        )
    }

    pub fn set_app_route_json(
        app_key: &str,
        pid: i32,
        bundle_id: &str,
        device_uid: &str,
        volume: f64,
        muted: bool,
    ) -> String {
        let Ok(c_key) = CString::new(app_key) else {
            return r#"{"ok":false,"status":"error","error":"Invalid app key"}"#.to_owned();
        };
        let Ok(c_bundle) = CString::new(bundle_id) else {
            return r#"{"ok":false,"status":"error","error":"Invalid bundle ID"}"#.to_owned();
        };
        let Ok(c_dev) = CString::new(device_uid) else {
            return r#"{"ok":false,"status":"error","error":"Invalid device UID"}"#.to_owned();
        };
        take_c_string(
            unsafe {
                ar_set_app_route_json(
                    c_key.as_ptr(),
                    pid as c_int,
                    c_bundle.as_ptr(),
                    c_dev.as_ptr(),
                    volume as c_double,
                    if muted { 1 } else { 0 },
                )
            },
            r#"{"ok":false,"status":"error","error":"Unknown error"}"#,
        )
    }

    pub fn set_app_volume(app_key: &str, volume: f64, muted: bool) -> bool {
        let Ok(c_key) = CString::new(app_key) else {
            return false;
        };
        unsafe { ar_set_app_volume(c_key.as_ptr(), volume as c_double, if muted { 1 } else { 0 }) != 0 }
    }

    pub fn clear_all_routes() -> u32 {
        unsafe { ar_clear_all_routes() as u32 }
    }

    pub fn open_privacy_settings() -> bool {
        unsafe { ar_open_privacy_settings() != 0 }
    }
}

#[cfg(not(target_os = "macos"))]
mod macos {
    pub fn is_supported() -> bool {
        false
    }
    pub fn list_devices_json() -> String {
        "[]".to_owned()
    }
    pub fn list_apps_json() -> String {
        "[]".to_owned()
    }
    pub fn set_default_device_json(_device_uid: &str) -> String {
        r#"{"ok":false,"error":"仅支持 macOS 14.2+"}"#.to_owned()
    }
    pub fn set_app_route_json(
        _app_key: &str,
        _pid: i32,
        _bundle_id: &str,
        _device_uid: &str,
        _volume: f64,
        _muted: bool,
    ) -> String {
        r#"{"ok":false,"status":"error","error":"仅支持 macOS 14.2+"}"#.to_owned()
    }
    pub fn set_app_volume(_app_key: &str, _volume: f64, _muted: bool) -> bool {
        false
    }
    pub fn clear_all_routes() -> u32 {
        0
    }
    pub fn open_privacy_settings() -> bool {
        false
    }
}

/// What the nshm exports to TSX, imported from `audiorouter-native`.
#[native_module("audiorouter-native")]
fn native(registry: &mut Registry) {
    registry.module::<AudioEngine>();
}

/// macOS per-app Core Audio output routing engine.
#[module]
pub struct AudioEngine;

#[module]
impl AudioEngine {
    /// Returns true if Core Audio Process Taps are supported (macOS 14.2+).
    pub fn is_supported() -> bool {
        macos::is_supported()
    }

    /// Returns JSON array of available audio output devices.
    pub fn list_devices_json() -> String {
        macos::list_devices_json()
    }

    /// Returns JSON array of running apps with audio & routing state.
    pub fn list_apps_json() -> String {
        macos::list_apps_json()
    }

    /// Switches the macOS system default output device by UID. Returns JSON `{ ok, error? }`.
    pub fn set_default_device(device_uid: String) -> String {
        macos::set_default_device_json(&device_uid)
    }

    /// Routes an app to a specific output device UID (pass "" or "default" to restore system default).
    /// Returns JSON `{ ok, status, error }`.
    pub fn set_app_route(
        app_key: String,
        pid: i32,
        bundle_id: String,
        device_uid: String,
        volume: f64,
        muted: bool,
    ) -> String {
        macos::set_app_route_json(&app_key, pid, &bundle_id, &device_uid, volume, muted)
    }

    /// Adjusts real-time volume (0.0..2.0) and mute for an actively routed app.
    pub fn set_app_volume(app_key: String, volume: f64, muted: bool) -> bool {
        macos::set_app_volume(&app_key, volume, muted)
    }

    /// Stops and clears all active per-app audio routes. Returns number of cleared routes.
    pub fn clear_all_routes() -> u32 {
        macos::clear_all_routes()
    }

    /// Opens macOS System Settings → Privacy & Security → System Audio Recording.
    pub fn open_privacy_settings() -> bool {
        macos::open_privacy_settings()
    }
}
