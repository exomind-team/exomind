use super::*;
use crate::storage::Persistence;
use rand::{RngCore, rngs::OsRng};
use ring::aead::{AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey};
use sha2::{Digest, Sha256};

pub(crate) fn initialize(
    persistence: &mut Persistence,
    device: DeviceId,
) -> Result<Uuid, HostError> {
    let mut anchor = Sha256::new();
    anchor.update(persistence.root.as_os_str().as_encoded_bytes());
    let metadata = std::fs::metadata(&persistence.root)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        anchor.update(metadata.ino().to_be_bytes());
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        anchor.update(metadata.creation_time().to_be_bytes());
    }
    anchor.update(device.to_string());
    let locator = format!("{:x}", anchor.finalize());
    let tx = persistence.auth.transaction()?;
    let installed: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name='member_instance')",
        [],
        |row| row.get(0),
    )?;
    let id = if installed {
        let (id, stored): (String, String) = tx.query_row(
            "SELECT id,locator FROM member_instance WHERE singleton=1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        if locator != stored {
            return Err(HostError::InvalidRoot);
        }
        parse_id(&id)?
    } else {
        let id = Uuid::new_v4();
        tx.execute_batch("CREATE TABLE member_instance(singleton INTEGER PRIMARY KEY CHECK(singleton=1),id TEXT NOT NULL, locator TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS member_keys(id TEXT PRIMARY KEY,kind TEXT NOT NULL,public TEXT NOT NULL,secret BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS member_seats(profile TEXT NOT NULL,subject TEXT NOT NULL,kind TEXT NOT NULL,public TEXT NOT NULL, PRIMARY KEY(profile,subject));
        CREATE TABLE IF NOT EXISTS member_devices(profile TEXT NOT NULL,subject TEXT NOT NULL,device TEXT NOT NULL,instance TEXT NOT NULL,PRIMARY KEY(profile,subject,device));
        CREATE TABLE IF NOT EXISTS member_login(profile TEXT PRIMARY KEY,subject TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS member_native(grant_id TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS member_consumed(request TEXT PRIMARY KEY,expires INTEGER NOT NULL);")?;
        tx.execute(
            "INSERT INTO member_instance VALUES(1,?1,?2)",
            params![id.to_string(), locator],
        )?;
        id
    };
    tx.commit()?;
    Ok(id)
}

fn wrapping_key(persistence: &Persistence) -> Result<LessSafeKey, HostError> {
    let mut hash = Sha256::new();
    hash.update(b"exomind/local-principal-vault/1");
    hash.update(persistence.descriptor.owner_token.as_bytes());
    UnboundKey::new(&AES_256_GCM, &hash.finalize())
        .map(LessSafeKey::new)
        .map_err(|_| HostError::CredentialsUnavailable)
}

pub(super) fn seal(key: &LessSafeKey, aad: &[u8], clear: &[u8]) -> Result<Vec<u8>, HostError> {
    let mut nonce = [0u8; 12];
    OsRng
        .try_fill_bytes(&mut nonce)
        .map_err(|_| HostError::CredentialsUnavailable)?;
    let mut cipher = clear.to_vec();
    key.seal_in_place_append_tag(
        Nonce::assume_unique_for_key(nonce),
        Aad::from(aad),
        &mut cipher,
    )
    .map_err(|_| HostError::CredentialsUnavailable)?;
    let mut packet = nonce.to_vec();
    packet.extend(cipher);
    Ok(packet)
}

pub(super) fn unseal<'a>(
    key: &LessSafeKey,
    aad: &[u8],
    packet: &'a mut [u8],
) -> Result<&'a [u8], HostError> {
    if packet.len() < 28 || packet.len() > 512 {
        return Err(HostError::CredentialsUnavailable);
    }
    let (nonce, cipher) = packet.split_at_mut(12);
    key.open_in_place(
        Nonce::try_assume_unique_for_key(nonce).map_err(|_| HostError::CredentialsUnavailable)?,
        Aad::from(aad),
        cipher,
    )
    .map(|raw| &*raw)
    .map_err(|_| HostError::CredentialsUnavailable)
}

pub(super) struct PrivateKey(pub Vec<u8>);
impl Drop for PrivateKey {
    fn drop(&mut self) {
        use zeroize::Zeroize;
        self.0.zeroize();
    }
}
impl PrivateKey {
    pub(super) fn pair(&self) -> Result<Ed25519KeyPair, HostError> {
        Ed25519KeyPair::from_pkcs8(&self.0).map_err(|_| HostError::CredentialsUnavailable)
    }
}

pub(super) fn load(
    store: &Persistence,
    subject: Uuid,
    kind: AuthorKind,
) -> Result<Option<PrivateKey>, HostError> {
    let row: Option<(String, String, Vec<u8>)> = store
        .auth
        .query_row(
            "SELECT kind,public,secret FROM member_keys WHERE id=?1",
            [subject.to_string()],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    let Some((role, public, packet)) = row else {
        return Ok(None);
    };
    if role != kind_id(kind) {
        return Err(HostError::Forbidden);
    }
    let mut protected = PrivateKey(packet);
    let bytes = unseal(
        &wrapping_key(store)?,
        format!("{subject}/{role}/{public}").as_bytes(),
        &mut protected.0,
    )?;
    let secret = PrivateKey(bytes.to_vec());
    if key_text(&secret.pair()?) != public {
        return Err(HostError::CredentialsUnavailable);
    }
    Ok(Some(secret))
}

pub(super) fn protect(
    store: &Persistence,
    subject: Uuid,
    kind: AuthorKind,
    private: &PrivateKey,
) -> Result<Vec<u8>, HostError> {
    let public = key_text(&private.pair()?);
    seal(
        &wrapping_key(store)?,
        format!("{subject}/{}/{public}", kind_id(kind)).as_bytes(),
        &private.0,
    )
}
