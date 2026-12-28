use super::*;
use ring::{
    aead::{AES_256_GCM, LessSafeKey, UnboundKey},
    agreement::{EphemeralPrivateKey, UnparsedPublicKey, X25519, agree_ephemeral},
    hkdf::{HKDF_SHA256, Salt},
    rand::SystemRandom,
};
use std::time::{Duration, Instant};

const TTL_MS: i64 = 300_000;
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Challenge {
    profile: ProfileId,
    subject: Uuid,
    instance: Uuid,
    device: DeviceId,
    expires: i64,
    nonce: Uuid,
    public: String,
    recipient: String,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Response {
    sender: String,
    request_hash: String,
    sealed: String,
    signature: String,
}
pub(crate) struct LoginRequest {
    private: EphemeralPrivateKey,
    request: String,
    issued: Instant,
    previous: Uuid,
}
fn ephemeral() -> Result<(EphemeralPrivateKey, String), HostError> {
    let key = EphemeralPrivateKey::generate(&X25519, &SystemRandom::new())
        .map_err(|_| HostError::CredentialsUnavailable)?;
    let public = key
        .compute_public_key()
        .map_err(|_| HostError::CredentialsUnavailable)?;
    Ok((key, encode(public.as_ref())))
}
fn session_key(
    local: EphemeralPrivateKey,
    remote: &str,
    request: &str,
) -> Result<LessSafeKey, HostError> {
    let public = UnparsedPublicKey::new(&X25519, decode(remote)?);
    agree_ephemeral(local, &public, |shared| {
        let salt = Salt::new(HKDF_SHA256, request.as_bytes());
        let prk = salt.extract(shared);
        let info: &[&[u8]] = &[b"exomind/identity-login/1"];
        let key = prk
            .expand(info, &AES_256_GCM)
            .map_err(|_| HostError::CredentialsUnavailable)?;
        Ok(LessSafeKey::new(UnboundKey::from(key)))
    })
    .map_err(|_| HostError::Unauthorized)?
}
fn unpack<T: serde::de::DeserializeOwned>(packet: &str, prefix: &str) -> Result<T, HostError> {
    if packet.len() > 4096 {
        return Err(HostError::InvalidRequest);
    }
    let raw = decode(
        packet
            .strip_prefix(prefix)
            .ok_or(HostError::InvalidRequest)?,
    )?;
    serde_json::from_slice(&raw).map_err(|_| HostError::InvalidRequest)
}
fn check_code(request: &str) -> String {
    crate::storage::token_hash(request)[..12].to_owned()
}

impl BetaHost {
    pub(super) fn login(
        &self,
        store: &mut Resources,
        profile: ProfileId,
        writer: &WriterContext,
        action: MemberAction,
        allow_login: impl FnOnce(Uuid) -> bool,
    ) -> Result<MemberResult, HostError> {
        let mut pending = self
            .login_request
            .lock()
            .map_err(|_| HostError::StatePoisoned)?;
        let now = self.clock.sample()?.wall_ms;
        let previous = writer.attribution().1;
        let mut result = MemberResult::default();
        match action {
            MemberAction::RequestLogin { subject } => {
                if previous == subject || !can_address(store, profile, subject)? {
                    return Err(HostError::Forbidden);
                }
                let public:String=store.persistence.auth.query_row("SELECT public FROM member_seats WHERE profile=?1 AND subject=?2 AND kind='human'",params![profile.to_string(),subject.to_string()],|row|row.get(0)).optional()?.ok_or(HostError::Forbidden)?;
                let (private, recipient) = ephemeral()?;
                let challenge = Challenge {
                    profile,
                    subject,
                    device: self.device_id,
                    instance: self.instance_id,
                    expires: now.checked_add(TTL_MS).ok_or(HostError::ClockUnavailable)?,
                    nonce: Uuid::new_v4(),
                    public,
                    recipient,
                };
                let request = format!("EML1.{}", encode(&serde_json::to_vec(&challenge)?));
                result.check = Some(check_code(&request));
                result.packet = Some(request.clone());
                *pending = Some(LoginRequest {
                    private,
                    request,
                    issued: Instant::now(),
                    previous,
                });
            }
            MemberAction::ApproveLogin { request, check } => {
                let challenge: Challenge = unpack(&request, "EML1.")?;
                if challenge.profile != profile
                    || challenge.subject != previous
                    || challenge.instance == self.instance_id
                    || challenge.device == self.device_id
                    || challenge.nonce.is_nil()
                    || challenge.expires <= now
                    || challenge.expires > now.saturating_add(TTL_MS + 30_000)
                    || check_code(&request) != check.trim().to_lowercase()
                    || !crate::peers::active_member_origin(
                        &store.persistence.auth,
                        profile,
                        challenge.device,
                    )?
                    || !trusted(
                        store,
                        profile,
                        previous,
                        AuthorKind::Human,
                        self.device_id,
                        self.instance_id,
                        &challenge.public,
                    )?
                {
                    return Err(HostError::Forbidden);
                }
                let private = vault::load(&store.persistence, previous, AuthorKind::Human)?
                    .ok_or(HostError::Forbidden)?;
                let (secret, sender) = ephemeral()?;
                let key = session_key(secret, &challenge.recipient, &request)?;
                let sealed = encode(&vault::seal(&key, request.as_bytes(), &private.0)?);
                let request_hash = crate::storage::token_hash(&request);
                let message = serde_json::to_vec(&(
                    "exomind/approve-login/1",
                    &request_hash,
                    &sender,
                    &sealed,
                ))?;
                let signature = encode(private.pair()?.sign(&message).as_ref());
                let response = Response {
                    sender,
                    sealed,
                    request_hash,
                    signature,
                };
                let tx = store.persistence.auth.transaction()?;
                tx.execute(
                    "DELETE FROM member_consumed WHERE expires<?1",
                    [now.saturating_sub(TTL_MS)],
                )?;
                if tx.execute(
                    "INSERT OR IGNORE INTO member_consumed VALUES(?1,?2)",
                    params![challenge.nonce.to_string(), challenge.expires],
                )? != 1
                {
                    return Err(HostError::Unauthorized);
                }
                tx.commit()?;
                result.packet = Some(format!("EMR1.{}", encode(&serde_json::to_vec(&response)?)));
            }
            MemberAction::AcceptLogin { response } => {
                let reply: Response = unpack(&response, "EMR1.")?;
                let active = pending.as_ref().ok_or(HostError::Unauthorized)?;
                let challenge: Challenge = unpack(&active.request, "EML1.")?;
                if active.previous != previous
                    || challenge.profile != profile
                    || challenge.instance != self.instance_id
                    || active.issued.elapsed() >= Duration::from_millis(TTL_MS as u64)
                    || challenge.expires <= now
                    || reply.request_hash != crate::storage::token_hash(&active.request)
                    || !can_address(store, profile, challenge.subject)?
                {
                    return Err(HostError::Unauthorized);
                }
                let message = serde_json::to_vec(&(
                    "exomind/approve-login/1",
                    &reply.request_hash,
                    &reply.sender,
                    &reply.sealed,
                ))?;
                ring::signature::UnparsedPublicKey::new(
                    &ring::signature::ED25519,
                    decode(&challenge.public)?,
                )
                .verify(&message, &decode(&reply.signature)?)
                .map_err(|_| HostError::Unauthorized)?;
                if !allow_login(challenge.subject) {
                    return Err(HostError::Forbidden);
                }
                let active = pending.take().ok_or(HostError::Unauthorized)?;
                let key = session_key(active.private, &reply.sender, &active.request)?;
                let mut encrypted = vault::PrivateKey(decode(&reply.sealed)?);
                let secret = vault::PrivateKey(
                    vault::unseal(&key, active.request.as_bytes(), &mut encrypted.0)?.to_vec(),
                );
                if key_text(&secret.pair()?) != challenge.public {
                    return Err(HostError::Unauthorized);
                }
                let protected = vault::protect(
                    &store.persistence,
                    challenge.subject,
                    AuthorKind::Human,
                    &secret,
                )?;
                let tx = store.persistence.auth.transaction()?;
                let subject = challenge.subject.to_string();
                let profile = profile.to_string();
                tx.execute(
                    "INSERT OR IGNORE INTO member_keys VALUES(?1,'human',?2,?3)",
                    params![subject, challenge.public, protected],
                )?;
                let exists:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM member_keys k JOIN member_seats s ON k.id=s.subject AND k.public=s.public WHERE k.id=?1 AND k.public=?2 AND k.kind='human' AND s.profile=?3 AND s.kind='human')",params![subject,challenge.public,profile],|row|row.get(0))?;
                if !exists {
                    return Err(HostError::Unauthorized);
                }
                tx.execute(
                    "INSERT OR REPLACE INTO member_devices VALUES(?1,?2,?3,?4)",
                    params![
                        profile,
                        subject,
                        self.device_id.to_string(),
                        self.instance_id.to_string()
                    ],
                )?;
                tx.execute(
                    "INSERT OR REPLACE INTO member_login VALUES(?1,?2)",
                    params![profile, subject],
                )?;
                tx.commit()?;
            }
            MemberAction::CancelLogin => *pending = None,
            _ => return Err(HostError::InvalidRequest),
        }
        Ok(result)
    }
}
