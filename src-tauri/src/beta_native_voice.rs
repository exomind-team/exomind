use super::{trusted_url, trusted_window, NativeState};
use crate::commands::asr_commands::{beta, VolcanoAsrConfig};
use std::sync::{atomic::Ordering, Arc, Mutex};
use tauri::{State, WebviewWindow};
use tokio::sync::{mpsc, oneshot};
use tokio::time::{timeout, Duration};

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[path = "beta_voice_desktop.rs"]
mod desktop;

const LABEL: &str = "beta-voice";
type VoiceResult<T> = Result<T, &'static str>;

#[derive(Default)]
pub(super) struct VoiceState {
    cloud: Mutex<Cloud>,
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    desktop: desktop::Shortcut,
}

#[derive(Default)]
struct Cloud {
    credentials: Option<VolcanoAsrConfig>,
    active: Option<Stream>,
}

struct Stream {
    owner: String,
    request_id: uuid::Uuid,
    packets: mpsc::Sender<beta::Packet>,
    _cancel: oneshot::Sender<()>,
}

impl Cloud {
    fn active_for(&self, owner: &str, request_id: uuid::Uuid) -> VoiceResult<&Stream> {
        self.active
            .as_ref()
            .filter(|run| run.owner == owner && run.request_id == request_id)
            .ok_or("interrupted")
    }

    fn release(&mut self, owner: &str, request_id: uuid::Uuid) {
        if self.active_for(owner, request_id).is_ok() {
            self.active = None;
        }
    }
}

impl VoiceState {
    pub(super) fn document_closed(&self, label: &str) {
        if let Ok(mut cloud) = self.cloud.lock() {
            if cloud.active.as_ref().is_some_and(|run| run.owner == label) {
                cloud.active = None;
            }
        }
    }
}

fn authorize(window: &WebviewWindow, state: &NativeState, overlay: bool) -> VoiceResult<()> {
    if state.closing.load(Ordering::Acquire) {
        return Err("interrupted");
    }
    if overlay && window.label() == LABEL {
        let url = window.url().map_err(|_| "forbidden")?;
        if trusted_url(&url, state.dev_origin.as_ref()) {
            return Ok(());
        }
    }
    trusted_window(window, state).map_err(|_| "forbidden")
}

#[tauri::command]
pub(super) fn beta_volcano_config(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    voice: State<'_, Arc<VoiceState>>,
    action: String,
    app_key: Option<String>,
    access_key: Option<String>,
    resource_id: Option<String>,
) -> VoiceResult<bool> {
    authorize(&window, &state, false)?;
    let mut cloud = voice.cloud.lock().map_err(|_| "unavailable")?;
    match action.as_str() {
        "status" => {}
        "clear" => {
            cloud.active = None;
            cloud.credentials = None;
        }
        "configure" if cloud.active.is_none() => {
            cloud.credentials = Some(beta::credentials(
                app_key.ok_or("credentials")?,
                access_key.ok_or("credentials")?,
                resource_id.ok_or("credentials")?,
            )?);
        }
        "configure" => return Err("busy"),
        _ => return Err("unavailable"),
    }
    Ok(cloud.credentials.is_some())
}

#[tauri::command]
pub(super) async fn beta_volcano_stream(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    voice: State<'_, Arc<VoiceState>>,
    action: String,
    request_id: uuid::Uuid,
    updates: Option<tauri::ipc::JavaScriptChannelId>,
    language: Option<String>,
    timeout_ms: Option<u64>,
    pause_for_ms: Option<u32>,
    audio_data: Option<Vec<u8>>,
) -> VoiceResult<String> {
    authorize(&window, &state, true)?;
    if request_id.is_nil() {
        return Err("invalid");
    }
    let owner = window.label().to_owned();
    match action.as_str() {
        "start" => {
            let duration = timeout_ms
                .filter(|value| (10_000..=600_000).contains(value))
                .ok_or("invalid")?;
            let pause = pause_for_ms
                .filter(|value| (250..=30_000).contains(value))
                .ok_or("invalid")?;
            if language.as_deref() != Some("zh-CN") {
                return Err("language");
            }
            let updates = updates
                .ok_or("invalid")?
                .channel_on::<_, serde_json::Value>(window.as_ref().clone());
            let (packets, incoming) = mpsc::channel(2);
            let (release, cancelled) = oneshot::channel();
            let config = {
                let mut cloud = voice.cloud.lock().map_err(|_| "unavailable")?;
                if cloud.active.is_some() {
                    return Err("busy");
                }
                let config = cloud.credentials.clone().ok_or("credentials")?;
                cloud.active = Some(Stream {
                    owner: owner.clone(),
                    request_id,
                    packets,
                    _cancel: release,
                });
                config
            };
            let (initialized, ready) = oneshot::channel();
            let voice = Arc::clone(voice.inner());
            tokio::spawn(async move {
                let outcome = tokio::select! {
                    _ = cancelled => return,
                    result = timeout(
                        Duration::from_millis(duration),
                        beta::recognize(config, pause, initialized, &updates, incoming)
                    ) => result.unwrap_or(Err("timeout")),
                };
                if let Ok(mut cloud) = voice.cloud.lock() {
                    cloud.release(&owner, request_id);
                }
                if let Err(code) = outcome {
                    let _ = updates.send(serde_json::json!({ "code": code }));
                }
            });
            ready.await.map_err(|_| "service")?;
            Ok(String::new())
        }
        "cancel" => {
            voice
                .cloud
                .lock()
                .map_err(|_| "unavailable")?
                .release(&owner, request_id);
            Ok(String::new())
        }
        "push" | "finish" => {
            let audio = audio_data
                .filter(|bytes| bytes.len() <= 6400 && bytes.len() % 2 == 0)
                .ok_or("invalid")?;
            let packets = voice
                .cloud
                .lock()
                .map_err(|_| "unavailable")?
                .active_for(&owner, request_id)?
                .packets
                .clone();
            let (acknowledge, response) = oneshot::channel();
            packets
                .try_send(beta::Packet {
                    audio,
                    finish: action == "finish",
                    acknowledge,
                })
                .map_err(|_| "backlog")?;
            timeout(Duration::from_secs(30), response)
                .await
                .map_err(|_| "network_timeout")?
                .map_err(|_| "interrupted")?
        }
        _ => Err("invalid"),
    }
}

#[tauri::command]
pub(super) async fn beta_voice_shortcut(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    voice: State<'_, Arc<VoiceState>>,
    shortcut: Option<String>,
) -> VoiceResult<String> {
    authorize(&window, &state, false)?;
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        use tauri::Manager;
        let app = window.app_handle().clone();
        let voice = Arc::clone(voice.inner());
        tauri::async_runtime::spawn_blocking(move || voice.desktop.configure(&app, shortcut))
            .await
            .map_err(|_| "unavailable")?
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let _ = (voice, shortcut);
        Err("unavailable")
    }
}

#[tauri::command]
pub(super) async fn beta_voice_overlay(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    voice: State<'_, Arc<VoiceState>>,
    action: String,
    text: Option<String>,
) -> VoiceResult<()> {
    authorize(&window, &state, true)?;
    if window.label() != LABEL {
        return Err("forbidden");
    }
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        voice.desktop.handle(&window, &action, text)
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let _ = (voice, action, text);
        Err("unavailable")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cloud_stream_belongs_to_its_request_and_window() {
        let (packets, _incoming) = mpsc::channel(2);
        let (release, mut cancelled) = oneshot::channel();
        let request_id = uuid::Uuid::new_v4();
        let mut cloud = Cloud {
            credentials: None,
            active: Some(Stream {
                owner: "main".to_string(),
                request_id,
                packets,
                _cancel: release,
            }),
        };
        cloud.release(LABEL, request_id);
        cloud.release("main", uuid::Uuid::new_v4());
        assert!(cloud.active_for("main", request_id).is_ok());
        assert!(cloud.active_for(LABEL, request_id).is_err());
        cloud.release("main", request_id);
        assert!(cloud.active.is_none());
        assert!(matches!(
            cancelled.try_recv(),
            Err(oneshot::error::TryRecvError::Closed)
        ));
    }
}
