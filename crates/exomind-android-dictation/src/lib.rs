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
            && matches!(self.action.as_str(), "start" | "read" | "stop" | "cancel")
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
) -> Result<Snapshot, String> {
    let request = Request {
        request_id,
        action,
        language,
        network,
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
        };
        assert!(request.valid());
        request.action = "unknown".into();
        assert!(!request.valid());
        request.action = "cancel".into();
        request.request_id = "not-a-request".into();
        assert!(!request.valid());
    }
}
