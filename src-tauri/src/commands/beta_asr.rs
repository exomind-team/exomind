use super::{
    default_endpoint, ensure_success_response, is_final_response, open_configured_ws,
    parse_response_message, resolve_request_options, send_audio_frame, update_latest_response,
    VolcanoAsrConfig, VolcanoResponse,
};
use futures_util::{SinkExt, StreamExt};
use tauri::ipc::Channel;
use tokio::sync::{mpsc, oneshot};
use tokio::time::{timeout, Duration};
use tokio_tungstenite::tungstenite::Message;

type VoiceResult<T> = Result<T, &'static str>;

pub(crate) struct Packet {
    pub audio: Vec<u8>,
    pub finish: bool,
    pub acknowledge: oneshot::Sender<VoiceResult<String>>,
}

pub(crate) fn credentials(
    app_key: String,
    access_key: String,
    resource_id: String,
) -> VoiceResult<VolcanoAsrConfig> {
    if ![&app_key, &access_key, &resource_id].iter().all(|value| {
        !value.is_empty() && value.len() <= 512 && value.bytes().all(|byte| byte.is_ascii_graphic())
    }) || resource_id.len() > 128
    {
        return Err("credentials");
    }
    Ok(VolcanoAsrConfig {
        app_key,
        access_key,
        resource_id,
        endpoint: default_endpoint(),
        language: "zh-CN".to_string(),
        request: None,
    })
}

pub(crate) async fn recognize(
    mut config: VolcanoAsrConfig,
    pause_for_ms: u32,
    ready: oneshot::Sender<()>,
    updates: &Channel<serde_json::Value>,
    mut packets: mpsc::Receiver<Packet>,
) -> VoiceResult<()> {
    let mut options = resolve_request_options(&config);
    options.end_window_size = pause_for_ms;
    config.request = Some(options);
    let (socket, endpoint) = timeout(Duration::from_secs(15), open_configured_ws(&config))
        .await
        .map_err(|_| "network_timeout")?
        .map_err(|_| "service")?;
    let (mut writer, mut reader) = socket.split();
    ready.send(()).map_err(|_| "interrupted")?;
    let mut transcript = String::new();
    let mut duration = None;
    let mut finishing: Option<oneshot::Sender<VoiceResult<String>>> = None;
    loop {
        tokio::select! {
            packet = packets.recv(), if finishing.is_none() => {
                let Some(packet) = packet else { return Ok(()) };
                timeout(Duration::from_secs(10), send_audio_frame(&mut writer, &packet.audio, packet.finish))
                    .await.map_err(|_| "network_timeout")?.map_err(|_| "disconnected")?;
                if packet.finish {
                    finishing = Some(packet.acknowledge);
                } else if packet.acknowledge.send(Ok(String::new())).is_err() {
                    return Ok(());
                }
            }
            incoming = reader.next() => {
                let data = incoming.ok_or("disconnected")?.map_err(|_| "disconnected")?;
                let (response, complete) = match data {
                    Message::Binary(bytes) if bytes.len() <= 1024 * 1024 => {
                        let frame = parse_response_message(&bytes).map_err(|_| "service")?;
                        let complete = is_final_response(&endpoint, &frame);
                        (frame.response, complete)
                    }
                    Message::Text(value) if value.len() <= 1024 * 1024 => {
                        let parsed = serde_json::from_str::<VolcanoResponse>(&value).map_err(|_| "service")?;
                        (Some(parsed), false)
                    }
                    Message::Ping(data) => {
                        writer.send(Message::Pong(data)).await.map_err(|_| "disconnected")?;
                        continue;
                    }
                    Message::Pong(_) => continue,
                    Message::Close(_) => return Err("disconnected"),
                    _ => return Err("service"),
                };
                if let Some(response) = response {
                    ensure_success_response(&response).map_err(|_| "service")?;
                    update_latest_response(&response, &mut transcript, &mut duration);
                    if transcript.encode_utf16().count() > 8000 { return Err("limit"); }
                    if !transcript.is_empty() {
                        updates.send(serde_json::json!({ "text": transcript })).map_err(|_| "interrupted")?;
                    }
                }
                if complete {
                    let finish = finishing.take().ok_or("interrupted")?;
                    let _ = finish.send(Ok(transcript));
                    return Ok(());
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cloud_configuration_has_a_fixed_endpoint_and_rejects_invalid_headers() {
        let valid = credentials("app".into(), "key".into(), "resource".into()).unwrap();
        assert_eq!(valid.endpoint, "bigmodel_async");
        for bad in ["", "test\r\n", "a b", &"a".repeat(513)] {
            assert!(credentials("app".into(), bad.into(), "resource".into()).is_err());
        }
    }
}
