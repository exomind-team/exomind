use serde::{Deserialize, Serialize};
#[cfg(target_os = "android")]
use tauri::Manager;
use tauri::{plugin::TauriPlugin, Runtime};

#[cfg(target_os = "android")]
struct Dictation<R: Runtime>(tauri::plugin::PluginHandle<R>);

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    request_id: String,
    phase: String,
    text: Option<String>,
    level: Option<f32>,
    code: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    request_id: String,
    action: String,
    language: String,
    network: bool,
    pause_for_ms: u32,
    minimum_ms: u32,
    timeout_ms: u32,
}

impl Request {
    fn valid(&self) -> bool {
        self.request_id.len() == 36
            && self
                .request_id
                .bytes()
                .enumerate()
                .all(|(index, byte)| match index {
                    8 | 13 | 18 | 23 => byte == b'-',
                    _ => byte.is_ascii_hexdigit(),
                })
            && matches!(
                self.action.as_str(),
                "probe" | "start" | "read" | "stop" | "cancel"
            )
            && (250..=30_000).contains(&self.pause_for_ms)
            && (250..=30_000).contains(&self.minimum_ms)
            && (10_000..=600_000).contains(&self.timeout_ms)
            && self.pause_for_ms <= self.timeout_ms
            && self.minimum_ms <= self.timeout_ms
            && matches!(
                self.language.as_str(),
                "zh-CN" | "zh-TW" | "en-US" | "ja-JP"
            )
    }
}

#[tauri::command]
async fn control<R: Runtime>(
    window: tauri::WebviewWindow<R>,
    request_id: String,
    action: String,
    language: String,
    network: bool,
    pause_for_ms: u32,
    minimum_ms: u32,
    timeout_ms: u32,
) -> Result<Snapshot, String> {
    let request = Request {
        request_id,
        action,
        language,
        network,
        pause_for_ms,
        minimum_ms,
        timeout_ms,
    };
    if window.label() != "main" || !request.valid() {
        return Err("invalid_dictation_request".into());
    }
    #[cfg(target_os = "android")]
    {
        window
            .state::<Dictation<R>>()
            .0
            .run_mobile_plugin_async("control", request)
            .await
            .map_err(|_| "recognizer_unavailable".into())
    }
    #[cfg(not(target_os = "android"))]
    Err("recognizer_unavailable".into())
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    tauri::plugin::Builder::<R>::new("exomind-android-dictation")
        .invoke_handler(tauri::generate_handler![control])
        .setup(|_app, _api| {
            #[cfg(target_os = "android")]
            _app.manage(Dictation(_api.register_android_plugin(
                "app.tauri.exominddictation",
                "DictationPlugin",
            )?));
            Ok(())
        })
        .build()
}

#[cfg(test)]
mod tests {
    use super::Request;

    #[test]
    fn bounds_actions_and_request_identity() {
        let mut request = Request {
            request_id: "00000000-0000-4000-8000-000000000001".into(),
            action: "start".into(),
            language: "zh-CN".into(),
            network: false,
            pause_for_ms: 4_000,
            minimum_ms: 4_000,
            timeout_ms: 60_000,
        };
        assert!(request.valid());
        request.action = "probe".into();
        assert!(request.valid());
        request.minimum_ms = 0;
        assert!(!request.valid());
        request.minimum_ms = 30_000;
        request.timeout_ms = 10_000;
        assert!(!request.valid());
        request.timeout_ms = 600_001;
        assert!(!request.valid());
        request.timeout_ms = 600_000;
        assert!(request.valid());
        request.pause_for_ms = 30_001;
        assert!(!request.valid());
        request.pause_for_ms = 2_000;
        request.action = "unknown".into();
        assert!(!request.valid());
        request.action = "cancel".into();
        request.request_id = "not-a-request".into();
        assert!(!request.valid());
    }
}
