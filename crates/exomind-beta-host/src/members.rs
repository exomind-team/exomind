mod login;
mod proof;
mod vault;
mod window;
pub use window::WindowIdentity;
pub(crate) use window::check_window_subject;
use crate::{BetaHost, HostError, Resources, Session, context, resources};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use exomind_core::{
    AuthorKind, CaptureCommand, CommandId, DeviceId, EventId, EventPage, EventQuery, EventRecord,
    ProfileId, Receipt, TimelineItem, WriterContext,
};
pub(crate) use login::LoginRequest;
use ring::signature::{Ed25519KeyPair, KeyPair};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use uuid::Uuid;
pub(crate) use vault::initialize;

fn encode(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}
fn decode(text: &str) -> Result<Vec<u8>, HostError> {
    URL_SAFE_NO_PAD
        .decode(text)
        .map_err(|_| HostError::InvalidRequest)
}
fn parse_id(raw: &str) -> Result<Uuid, HostError> {
    Uuid::parse_str(raw)
        .ok()
        .filter(|id| !id.is_nil() && id.to_string() == raw)
        .ok_or(HostError::InvalidRequest)
}
fn valid_name(name: &str) -> Result<String, HostError> {
    let name = name.trim();
    if name.is_empty()
        || name.len() > 96
        || name.chars().count() > 32
        || name.chars().any(|ch| {
            ch.is_control() || matches!(ch,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
        })
    {
        return Err(HostError::InvalidRequest);
    }
    Ok(name.to_owned())
}
fn kind_id(kind: AuthorKind) -> &'static str {
    match kind {
        AuthorKind::Human => "human",
        AuthorKind::AgentNote => "agent_note",
    }
}
fn key_text(pair: &Ed25519KeyPair) -> String {
    encode(pair.public_key().as_ref())
}

#[derive(Clone, Serialize)]
pub struct Member {
    pub subject: Uuid,
    pub device_id: DeviceId,
    pub instance_id: Uuid,
    pub event_id: EventId,
    pub kind: AuthorKind,
    pub program: bool,
    pub name: String,
    pub alias: String,
    pub revision: u64,
    pub public_key: String,
    pub fingerprint: String,
    pub trusted: bool,
    pub active: bool,
}

#[derive(Serialize)]
pub struct Directory {
    pub profile_id: ProfileId,
    pub instance_id: Uuid,
    pub subject: Option<Uuid>,
    pub members: Vec<Member>,
    pub truncated: bool,
}

#[derive(Serialize)]
pub struct MentionPage {
    #[serde(flatten)]
    page: EventPage,
    references: BTreeMap<String, Vec<Reference>>,
}

#[derive(Serialize)]
struct Reference {
    kind: String,
    target: Uuid,
    start_utf16: usize,
    length_utf16: usize,
}

impl From<EventPage> for MentionPage {
    fn from(page: EventPage) -> Self {
        let references = page
            .items
            .iter()
            .map(|record| {
                let refs = record
                    .tags
                    .iter()
                    .filter_map(|tag| {
                        let mut parts = tag.strip_prefix("ref1:")?.split(':');
                        let kind = parts.next()?.to_owned();
                        let target = parse_id(parts.next()?).ok()?;
                        let start_utf16 = parts.next()?.parse().ok()?;
                        let length_utf16 = parts.next()?.parse().ok()?;
                        Some(Reference {
                            kind,
                            target,
                            start_utf16,
                            length_utf16,
                        })
                    })
                    .collect();
                (record.event_id.to_string(), refs)
            })
            .collect();
        Self { page, references }
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum MemberAction {
    Publish {
        name: String,
        alias: String,
        grant_id: Option<Uuid>,
        #[serde(default)]
        program: bool,
    },
    Trust {
        event_id: EventId,
        fingerprint: String,
    },
    Forget {
        subject: Uuid,
        device_id: DeviceId,
    },
    RequestLogin {
        subject: Uuid,
    },
    ApproveLogin {
        request: String,
        check: String,
    },
    AcceptLogin {
        response: String,
    },
    CancelLogin,
    LocalIdentity,
}

#[derive(Default, Serialize)]
pub struct MemberResult {
    pub packet: Option<String>,
    pub check: Option<String>,
    pub event_id: Option<EventId>,
}

pub(crate) fn native_subject(
    auth: &Connection,
    profile: ProfileId,
    grant: Uuid,
) -> Result<Option<Uuid>, HostError> {
    let id:Option<String>=auth.query_row("SELECT subject FROM member_login WHERE profile=?1 AND EXISTS (SELECT 1 FROM member_native WHERE grant_id=?2)",params![profile.to_string(),grant.to_string()],|row|row.get(0)).optional()?;
    id.as_deref().map(parse_id).transpose()
}

fn trusted(
    store: &Resources,
    profile: ProfileId,
    subject: Uuid,
    kind: AuthorKind,
    device: DeviceId,
    instance: Uuid,
    key: &str,
) -> Result<bool, HostError> {
    Ok(store.persistence.auth.query_row("SELECT EXISTS(SELECT 1 FROM member_seats s JOIN member_devices d USING(profile,subject) WHERE s.profile=?1 AND s.subject=?2 AND s.kind=?3 AND s.public=?4 AND d.device=?5 AND d.instance=?6)",
        params![profile.to_string(),subject.to_string(),kind_id(kind),key,device.to_string(),instance.to_string()],|row|row.get(0))?)
}

fn bind(tx: &Connection, profile: ProfileId, card: &Member) -> Result<(), HostError> {
    let id = card.subject.to_string();
    let role = kind_id(card.kind);
    let conflict:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM member_seats WHERE subject=?1 AND (public<>?2 OR kind<>?3) UNION ALL SELECT 1 FROM member_keys WHERE id=?1 AND (public<>?2 OR kind<>?3))",
        params![id,card.public_key,role],|row|row.get(0))?;
    if conflict {
        return Err(HostError::Forbidden);
    }
    tx.execute(
        "INSERT OR IGNORE INTO member_seats VALUES(?1,?2,?3,?4)",
        params![profile.to_string(), id, role, card.public_key],
    )?;
    tx.execute(
        "INSERT OR IGNORE INTO member_devices VALUES(?1,?2,?3,?4)",
        params![
            profile.to_string(),
            id,
            card.device_id.to_string(),
            card.instance_id.to_string()
        ],
    )?;
    let matches: bool = tx.query_row(
        "SELECT instance=?4 FROM member_devices WHERE profile=?1 AND subject=?2 AND device=?3",
        params![
            profile.to_string(),
            id,
            card.device_id.to_string(),
            card.instance_id.to_string()
        ],
        |row| row.get(0),
    )?;
    if !matches {
        return Err(HostError::Forbidden);
    }
    Ok(())
}

fn active_origin(
    store: &Resources,
    profile: ProfileId,
    subject: Uuid,
    kind: AuthorKind,
    device: DeviceId,
) -> Result<bool, HostError> {
    if device != store.core.device_id() {
        return crate::peers::active_member_origin(&store.persistence.auth, profile, device);
    }
    if kind == AuthorKind::Human {
        return Ok(true);
    }
    Ok(store.persistence.auth.query_row("SELECT EXISTS(SELECT 1 FROM grants WHERE profile_id=?1 AND agent_id=?2 AND revoked=0 AND kind IN ('agent_note','summary_producer'))",params![profile.to_string(),subject.to_string()],|row|row.get(0))?)
}

fn can_address(store: &Resources, profile: ProfileId, subject: Uuid) -> Result<bool, HostError> {
    let mut statement=store.persistence.auth.prepare("SELECT d.device,s.kind FROM member_devices d JOIN member_seats s USING(profile,subject) WHERE profile=?1 AND subject=?2 LIMIT 128")?;
    let rows = statement.query_map(params![profile.to_string(), subject.to_string()], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })?;
    for row in rows {
        let (device, role) = row?;
        let kind = if role == "human" {
            AuthorKind::Human
        } else {
            AuthorKind::AgentNote
        };
        if active_origin(
            store,
            profile,
            subject,
            kind,
            device.parse().map_err(|_| HostError::InvalidRequest)?,
        )? {
            return Ok(true);
        }
    }
    Ok(false)
}

fn delivery_tag(subject: Uuid, public: &str) -> String {
    format!("to1:{subject}:{}", crate::storage::token_hash(public))
}

fn recipient_index(
    store: &Resources,
    profile: ProfileId,
    writer: &WriterContext,
    instance: Uuid,
) -> Result<Option<String>, HostError> {
    let (device, subject, kind) = writer.attribution();
    let Some(private) = vault::load(&store.persistence, subject, kind)? else {
        return Ok(None);
    };
    let public = key_text(&private.pair()?);
    Ok(
        trusted(store, profile, subject, kind, device, instance, &public)?
            .then(|| delivery_tag(subject, &public)),
    )
}

fn directory(
    store: &Resources,
    writer: &WriterContext,
    profile: ProfileId,
    instance: Uuid,
    subject: Option<Uuid>,
) -> Result<Directory, HostError> {
    let mut query = EventQuery {
        limit: 100,
        ..Default::default()
    };
    let mut cards = BTreeMap::new();
    for _ in 0..8 {
        let page = store
            .core
            .events_page_with_tag(writer, profile, &query, Some(proof::CARD))?;
        query.through = Some(page.highwater);
        for event in page.items {
            let Some(mut card) = proof::parse_card(&event) else {
                continue;
            };
            let index = (
                card.subject,
                card.device_id.to_string(),
                card.fingerprint.clone(),
            );
            let prior: &mut Member = cards.entry(index).or_insert_with(|| card.clone());
            if prior.revision > card.revision {
                continue;
            }
            card.trusted = trusted(
                store,
                profile,
                card.subject,
                card.kind,
                card.device_id,
                card.instance_id,
                &card.public_key,
            )?;
            card.active = card.trusted
                && active_origin(store, profile, card.subject, card.kind, card.device_id)?;
            *prior = card;
        }
        query.before = page.next_before;
        if query.before.is_none() {
            break;
        }
    }
    Ok(Directory {
        profile_id: profile,
        instance_id: instance,
        subject,
        members: cards.into_values().collect(),
        truncated: query.before.is_some(),
    })
}

fn capture_at(
    store: &Resources,
    writer: &WriterContext,
    profile: ProfileId,
    event: EventId,
) -> Result<EventRecord, HostError> {
    match store.core.read_timeline_event(writer, profile, event)? {
        Some(TimelineItem::Capture(record)) => Ok(record),
        _ => Err(HostError::NotFound),
    }
}

fn verified(store: &Resources, record: &EventRecord) -> Result<bool, HostError> {
    let Some((instance, key)) = proof::verify(record) else {
        return Ok(false);
    };
    trusted(
        store,
        record.profile_id,
        record.author_id,
        record.author_kind,
        record.device_id,
        instance,
        key,
    )
}

impl BetaHost {
    pub fn members(&self, session: &Session, profile: ProfileId) -> Result<Directory, HostError> {
        let state = self.active_state()?;
        let store = resources(&state)?;
        let auth = self.profile_authority(store, session, profile, false)?;
        let writer = context(&store.core, &auth)?;
        let subject = (auth.kind != crate::GrantKind::Observer).then(|| writer.attribution().1);
        directory(store, &writer, profile, self.instance_id, subject)
    }

    pub fn verified_authors(
        &self,
        session: &Session,
        profile: ProfileId,
        ids: &[EventId],
    ) -> Result<Vec<EventId>, HostError> {
        if ids.len() > 100 {
            return Err(HostError::InvalidRequest);
        }
        let state = self.active_state()?;
        let store = resources(&state)?;
        let writer = context(
            &store.core,
            &self.profile_authority(store, session, profile, false)?,
        )?;
        let mut confirmed = Vec::new();
        for id in ids {
            if let Some(TimelineItem::Capture(record)) =
                store.core.read_timeline_event(&writer, profile, *id)?
            {
                if verified(store, &record)? {
                    confirmed.push(*id)
                }
            }
        }
        Ok(confirmed)
    }

    pub fn mentions(
        &self,
        session: &Session,
        profile: ProfileId,
        query: &EventQuery,
    ) -> Result<EventPage, HostError> {
        let state = self.active_state()?;
        let store = resources(&state)?;
        let auth = self.profile_authority(store, session, profile, false)?;
        if auth.kind == crate::GrantKind::Observer {
            return Err(HostError::Forbidden);
        }
        let writer = context(&store.core, &auth)?;
        let subject = writer.attribution().1;
        let index = recipient_index(store, profile, &writer, self.instance_id)?;
        let mut page = store.core.events_page_with_tag(
            &writer,
            profile,
            query,
            Some(index.as_deref().unwrap_or("to1:unregistered")),
        )?;
        if index.is_none() {
            page.items.clear();
            page.next_before = None;
            return Ok(page);
        }
        let mut records = Vec::new();
        for record in page.items {
            if verified(store, &record)?
                && record
                    .tags
                    .iter()
                    .any(|tag| tag.starts_with(&format!("ref1:member:{subject}:")))
            {
                records.push(record);
            }
        }
        page.items = records;
        Ok(page)
    }

    pub fn manage_member(
        &self,
        owner: &Session,
        human: &Session,
        profile: ProfileId,
        action: MemberAction,
    ) -> Result<MemberResult, HostError> {
        self.manage_member_if(owner, human, profile, action, |_| true)
    }

    /// Native may veto a switch to an occupied writer before changing the saved
    /// login. The predicate runs under the Host gate; it must not re-enter it.
    pub fn manage_member_if(
        &self,
        owner: &Session,
        human: &Session,
        profile: ProfileId,
        action: MemberAction,
        allow_login: impl FnOnce(Uuid) -> bool,
    ) -> Result<MemberResult, HostError> {
        self.owner(owner)?;
        let mut state = self.active_state()?;
        let store = state.resources.as_mut().ok_or(HostError::Stopped)?;
        let auth = self.profile_authority(store, human, profile, true)?;
        if human.window_subject.is_some() || auth.kind != crate::GrantKind::Human {
            return Err(HostError::Forbidden);
        }
        let writer = context(&store.core, &auth)?;
        let mut result = MemberResult::default();
        match action {
            MemberAction::Publish {
                name,
                alias,
                grant_id,
                program,
            } => {
                let source = if let Some(grant) = grant_id {
                    let session = Session {
                        runtime_id: self.runtime_id,
                        authority: crate::Authority::Grant(grant),
                        window_subject: None,
                    };
                    let role = self.profile_authority(store, &session, profile, false)?;
                    if !matches!(
                        role.kind,
                        crate::GrantKind::AgentNote | crate::GrantKind::SummaryProducer
                    ) {
                        return Err(HostError::Forbidden);
                    }
                    context(&store.core, &role)?
                } else {
                    writer
                };
                if program && source.attribution().2 != AuthorKind::AgentNote {
                    return Err(HostError::InvalidRequest);
                }
                result.event_id =
                    Some(self.publish_card(store, &source, profile, &name, &alias, program)?);
            }
            MemberAction::Trust {
                event_id,
                fingerprint,
            } => {
                let card = proof::parse_card(&capture_at(store, &writer, profile, event_id)?)
                    .ok_or(HostError::InvalidRequest)?;
                if card.fingerprint != fingerprint
                    || card.device_id == self.device_id
                    || (card.subject == store.core.local_human(profile)?.attribution().1
                        && vault::load(&store.persistence, card.subject, AuthorKind::Human)?
                            .is_none())
                    || !active_origin(store, profile, card.subject, card.kind, card.device_id)?
                {
                    return Err(HostError::Forbidden);
                }
                let tx = store.persistence.auth.transaction()?;
                bind(&tx, profile, &card)?;
                tx.commit()?;
            }
            MemberAction::Forget { subject, device_id } => {
                if device_id == self.device_id {
                    return Err(HostError::InvalidRequest);
                }
                store.persistence.auth.execute(
                    "DELETE FROM member_devices WHERE profile=?1 AND subject=?2 AND device=?3",
                    params![
                        profile.to_string(),
                        subject.to_string(),
                        device_id.to_string()
                    ],
                )?;
            }
            MemberAction::LocalIdentity => {
                if !allow_login(store.core.local_human(profile)?.attribution().1) {
                    return Err(HostError::Forbidden);
                }
                store.persistence.auth.execute(
                    "DELETE FROM member_login WHERE profile=?1",
                    [profile.to_string()],
                )?;
            }
            other => return self.login(store, profile, &writer, other, allow_login),
        }
        Ok(result)
    }

    fn publish_card(
        &self,
        store: &mut Resources,
        writer: &WriterContext,
        profile: ProfileId,
        name: &str,
        alias: &str,
        program: bool,
    ) -> Result<EventId, HostError> {
        let name = valid_name(name)?;
        let alias = if alias.trim().is_empty() {
            name.clone()
        } else {
            valid_name(alias)?
        };
        let (device, subject, kind) = writer.attribution();
        let previous = directory(store, writer, profile, self.instance_id, Some(subject))?;
        if previous.truncated {
            return Err(HostError::PayloadTooLarge);
        }
        let revision = previous
            .members
            .iter()
            .filter(|card| card.device_id == device && card.subject == subject)
            .map(|card| card.revision)
            .max()
            .unwrap_or(0)
            .checked_add(1)
            .ok_or(HostError::InvalidRequest)?;
        let mut tags = vec![
            proof::CARD.into(),
            format!("id1.name:{name}"),
            format!("id1.alias:{alias}"),
            format!("id1.rev:{revision}"),
        ];
        if program {
            tags.push("id1.program".into())
        }
        let mut command = CaptureCommand {
            profile_id: profile,
            event_id: EventId::new(),
            command_id: CommandId::new(),
            occurred_at_ms: self.clock.sample()?.wall_ms,
            text: format!("成员名片 · {alias}"),
            tags,
            originals: vec![],
        };
        let private = match vault::load(&store.persistence, subject, kind)? {
            Some(key) => key,
            None => vault::PrivateKey(
                Ed25519KeyPair::generate_pkcs8(&ring::rand::SystemRandom::new())
                    .map_err(|_| HostError::CredentialsUnavailable)?
                    .as_ref()
                    .to_vec(),
            ),
        };
        let pair = private.pair()?;
        proof::sign(&mut command, writer, self.instance_id, &pair)?;
        let card = Member {
            subject,
            kind,
            program,
            device_id: device,
            instance_id: self.instance_id,
            event_id: command.event_id,
            public_key: key_text(&pair),
            name,
            alias,
            revision,
            trusted: true,
            active: true,
            fingerprint: String::new(),
        };
        let sealed = vault::protect(&store.persistence, subject, kind, &private)?;
        let tx = store.persistence.auth.transaction()?;
        bind(&tx, profile, &card)?;
        tx.execute(
            "INSERT OR IGNORE INTO member_keys VALUES(?1,?2,?3,?4)",
            params![subject.to_string(), kind_id(kind), card.public_key, sealed],
        )?;
        tx.commit()?;
        let receipt = store.core.submit(writer, &command)?;
        self.peers.committed(&receipt);
        Ok(receipt.event_id)
    }

    pub(super) fn submit_attributed(
        &self,
        store: &Resources,
        writer: &WriterContext,
        command: &CaptureCommand,
    ) -> Result<Receipt, HostError> {
        let mut prepared = command.clone();
        if let Some(receipt) = store.core.receipt(writer, command.command_id)? {
            if receipt.event_id != command.event_id {
                return Err(exomind_core::CoreError::CommandConflict.into());
            }
            let prior = capture_at(store, writer, command.profile_id, receipt.event_id)?;
            if command
                .tags
                .iter()
                .any(|tag| tag.starts_with("id1.") || tag.starts_with("to1:"))
            {
                return Err(HostError::Forbidden);
            }
            prepared.tags.extend(
                prior
                    .tags
                    .into_iter()
                    .filter(|tag| tag.starts_with("id1.") || tag.starts_with("to1:")),
            );
            return Ok(store.core.submit(writer, &prepared)?);
        }
        proof::check_references(store, writer, &mut prepared)?;
        let (device, subject, kind) = writer.attribution();
        let key: Option<String> = store
            .persistence
            .auth
            .query_row(
                "SELECT public FROM member_seats WHERE profile=?1 AND subject=?2",
                params![command.profile_id.to_string(), subject.to_string()],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(public) = key {
            if !trusted(
                store,
                command.profile_id,
                subject,
                kind,
                device,
                self.instance_id,
                &public,
            )? {
                return Err(HostError::Forbidden);
            }
            let secret = vault::load(&store.persistence, subject, kind)?
                .ok_or(HostError::CredentialsUnavailable)?;
            let pair = secret.pair()?;
            if public != key_text(&pair) {
                return Err(HostError::Forbidden);
            }
            proof::sign(&mut prepared, writer, self.instance_id, &pair)?;
        } else if prepared.tags.iter().any(|tag| tag.starts_with("to1:")) {
            return Err(HostError::Forbidden);
        }
        Ok(store.core.submit(writer, &prepared)?)
    }
}
