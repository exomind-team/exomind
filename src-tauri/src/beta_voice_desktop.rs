use super::{NativeState, VoiceResult, VoiceState, LABEL};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut as HotKey, ShortcutState};

#[derive(Default)]
pub(super) struct Shortcut {
    bound: Mutex<Option<HotKey>>,
    pressed: AtomicBool,
    opening: AtomicBool,
    target: Mutex<Option<Target>>,
}

#[derive(PartialEq, Eq, Debug)]
struct Target {
    parent: usize,
    child: usize,
    process: u32,
    thread: u32,
}

#[cfg(target_os = "windows")]
fn current_target() -> Option<Target> {
    use windows::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetGUIThreadInfo, GetWindowThreadProcessId, GUITHREADINFO,
    };
    let mut process = 0;
    let mut info = GUITHREADINFO {
        cbSize: std::mem::size_of::<GUITHREADINFO>() as u32,
        ..Default::default()
    };
    let parent = unsafe { GetForegroundWindow() };
    let thread = unsafe { GetWindowThreadProcessId(parent, Some(&mut process)) };
    if thread == 0
        || process == 0
        || unsafe { GetGUIThreadInfo(thread, &mut info) }.is_err()
        || info.hwndActive != parent
        || info.hwndFocus.0.is_null()
    {
        return None;
    }
    Some(Target {
        parent: parent.0 as usize,
        child: info.hwndFocus.0 as usize,
        process,
        thread,
    })
}

#[cfg(not(target_os = "windows"))]
fn current_target() -> Option<Target> {
    None
}

fn normalize(value: &str) -> VoiceResult<Option<HotKey>> {
    if value.trim().is_empty() {
        return Ok(None);
    }
    if value.len() > 128 {
        return Err("invalid");
    }
    let key = value.trim().parse::<HotKey>().map_err(|_| "invalid")?;
    if key.mods.is_empty() {
        return Err("invalid");
    }
    Ok(Some(key))
}

impl Shortcut {
    pub(super) fn configure(&self, app: &AppHandle, value: Option<String>) -> VoiceResult<String> {
        let mut bound = self.bound.lock().map_err(|_| "busy")?;
        let Some(value) = value else {
            return Ok(bound.map(|key| key.to_string()).unwrap_or_default());
        };
        let next = normalize(&value)?;
        if *bound != next {
            if let Some(key) = next {
                if app.global_shortcut().is_registered(key) {
                    return Err("conflict");
                }
                app.global_shortcut()
                    .on_shortcut(key, move |app, _, event| {
                        let voice = app.state::<Arc<VoiceState>>();
                        if event.state == ShortcutState::Released {
                            voice.desktop.pressed.store(false, Ordering::Release);
                            return;
                        }
                        if voice.desktop.pressed.swap(true, Ordering::AcqRel)
                            || app
                                .state::<Arc<NativeState>>()
                                .closing
                                .load(Ordering::Acquire)
                        {
                            return;
                        }
                        if let Some(window) = app.get_webview_window(LABEL) {
                            let _ = window.emit_to(LABEL, "beta-voice-stop", ());
                            return;
                        }
                        if voice.desktop.opening.swap(true, Ordering::AcqRel) {
                            return;
                        }
                        let target = current_target();
                        let app = app.clone();
                        tauri::async_runtime::spawn_blocking(move || {
                            let voice = app.state::<Arc<VoiceState>>();
                            if voice.desktop.open(&app, target).is_err() {
                                let _ = app.emit_to(crate::beta_native::primary_label(&app), "beta-voice-open-failed", ());
                            }
                            voice.desktop.opening.store(false, Ordering::Release);
                        });
                    })
                    .map_err(|_| "conflict")?;
            }
            if let Some(old) = *bound {
                if app.global_shortcut().unregister(old).is_err() {
                    if let Some(key) = next {
                        let _ = app.global_shortcut().unregister(key);
                    }
                    return Err("busy");
                }
            }
            *bound = next;
            self.pressed.store(false, Ordering::Release);
        }
        Ok(next.map(|key| key.to_string()).unwrap_or_default())
    }

    fn open(&self, app: &AppHandle, target: Option<Target>) -> VoiceResult<()> {
        *self.target.lock().map_err(|_| "busy")? = target;
        let builder = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("beta.html".into()))
            .title("外心 · 快捷听写")
            .inner_size(438.0, 244.0)
            .always_on_top(true)
            .decorations(false)
            .resizable(false)
            .skip_taskbar(true)
            .focused(false)
            .focusable(false)
            .center();
        let builder = match crate::dev_instance_paths::resolve_main_webview_data_dir() {
            Some(path) => builder.data_directory(path),
            None => builder,
        };
        builder.build().map_err(|_| "unavailable")?;
        Ok(())
    }

    pub(super) fn handle(
        &self,
        window: &WebviewWindow,
        action: &str,
        text: Option<String>,
    ) -> VoiceResult<()> {
        if action == "close" {
            *self.target.lock().map_err(|_| "busy")? = None;
            return window.destroy().map_err(|_| "unavailable");
        }
        let text = text
            .filter(|value| !value.trim().is_empty() && value.encode_utf16().count() <= 8000)
            .ok_or("invalid")?;
        if action == "copy" {
            return window
                .clipboard()
                .write_text(text)
                .map_err(|_| "unavailable");
        }
        if action != "insert" || text.chars().any(char::is_control) {
            return Err("invalid");
        }
        #[cfg(target_os = "windows")]
        {
            use enigo::{Enigo, Keyboard, Settings};
            let mut input = Enigo::new(&Settings::default()).map_err(|_| "unavailable")?;
            let mut target = self.target.lock().map_err(|_| "busy")?;
            if target.is_none() || *target != current_target() {
                return Err("target_changed");
            }
            *target = None;
            input.text(&text).map_err(|_| "unavailable")
        }
        #[cfg(not(target_os = "windows"))]
        Err("unavailable")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn voice_shortcut_requires_a_modifier_and_can_be_unbound() {
        assert!(normalize("Space").is_err());
        assert!(normalize("Ctrl+Alt+V").unwrap().is_some());
        assert!(normalize(" ").unwrap().is_none());
    }
}
