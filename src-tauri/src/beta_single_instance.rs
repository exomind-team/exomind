//! The Host lock is the sole admission gate. This local channel can only ask
//! the lock holder to open a login window; it carries no arguments or credentials.
use super::{windows_book, NativeState};
use sha2::{Digest, Sha256};
use std::{
    path::Path,
    sync::{atomic::Ordering, Arc},
    time::Duration,
};
use tauri::{AppHandle, Manager};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

fn endpoint(root: &Path) -> std::io::Result<String> {
    let path = root.canonicalize()?;
    let digest = format!("{:x}", Sha256::digest(path.as_os_str().as_encoded_bytes()));
    #[cfg(windows)]
    return Ok(format!(r"\\.\pipe\exomind-beta-{}", &digest[..32]));
    #[cfg(unix)]
    Ok(format!(
        "/tmp/exomind-beta-{}-{}.sock",
        unsafe { libc::geteuid() },
        &digest[..32]
    ))
}

const REQUEST: &[u8] = b"open-login/1";
async fn serve(
    mut stream: impl tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
    app: &AppHandle,
) {
    let mut message = [0; REQUEST.len()];
    if !matches!(
        tokio::time::timeout(Duration::from_secs(1), stream.read_exact(&mut message)).await,
        Ok(Ok(_))
    ) || message != REQUEST
    {
        return;
    }
    let result = windows_book::open_secondary(app);
    let _ = stream
        .write_all(if result.is_ok() { b"1" } else { b"0" })
        .await;
}

pub(super) fn start(app: &AppHandle, root: &Path) {
    let Ok(address) = endpoint(root) else { return };
    let handle = app.clone();
    let task = tauri::async_runtime::spawn(async move {
        #[cfg(unix)]
        let listener = {
            use std::os::unix::fs::{FileTypeExt, MetadataExt, PermissionsExt};
            if let Ok(metadata) = std::fs::symlink_metadata(&address) {
                if !metadata.file_type().is_socket() || metadata.uid() != unsafe { libc::geteuid() }
                {
                    return;
                }
                if std::fs::remove_file(&address).is_err() {
                    return;
                }
            }
            let Ok(listener) = tokio::net::UnixListener::bind(&address) else {
                return;
            };
            if std::fs::set_permissions(&address, std::fs::Permissions::from_mode(0o600)).is_err() {
                return;
            }
            listener
        };
        #[cfg(windows)]
        let mut first = true;
        loop {
            #[cfg(windows)]
            let stream = {
                let Ok(pipe) = tokio::net::windows::named_pipe::ServerOptions::new()
                    .first_pipe_instance(first)
                    .reject_remote_clients(true)
                    .create(&address)
                else {
                    break;
                };
                first = false;
                if pipe.connect().await.is_err() {
                    break;
                }
                pipe
            };
            #[cfg(unix)]
            let Ok((stream, _)) = listener.accept().await
            else {
                break;
            };
            if handle
                .try_state::<Arc<NativeState>>()
                .is_none_or(|s| s.closing.load(Ordering::Acquire))
            {
                break;
            }
            serve(stream, &handle).await;
        }
    });
    app.manage(Channel(task));
}
struct Channel(tauri::async_runtime::JoinHandle<()>);
impl Drop for Channel {
    fn drop(&mut self) {
        self.0.abort();
    }
}

pub(super) fn forward(root: &Path) -> bool {
    let Ok(address) = endpoint(root) else {
        return false;
    };
    let result = tauri::async_runtime::block_on(async {
        tokio::time::timeout(Duration::from_secs(8), async {
            // The first process might still be constructing its window.
            let mut stream = loop {
                #[cfg(windows)]
                let connection =
                    tokio::net::windows::named_pipe::ClientOptions::new().open(&address);
                #[cfg(unix)]
                let connection = tokio::net::UnixStream::connect(&address).await;
                if let Ok(stream) = connection {
                    break stream;
                }
                tokio::time::sleep(Duration::from_millis(150)).await;
            };
            stream.write_all(REQUEST).await?;
            stream.read_u8().await
        })
        .await
    });
    matches!(result, Ok(Ok(b'1')))
}
