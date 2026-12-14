use super::*;
use exomind_core::OriginalRef;
use std::collections::BTreeSet;

pub(super) const CARD: &str = "id1.card";
const KEY: &str = "id1.key:";
const INSTANCE: &str = "id1.instance:";
const SIGN: &str = "id1.signature:";
const CERT: &str = "id1.certificate:";

#[derive(Serialize)]
struct Signed<'a> {
    domain: &'static str,
    profile: ProfileId,
    device: DeviceId,
    author: Uuid,
    kind: AuthorKind,
    event: EventId,
    occurred_at_ms: i64,
    text: &'a str,
    originals: &'a [OriginalRef],
    tags: BTreeSet<&'a str>,
}

pub(super) fn field<'a>(tags: &'a [String], prefix: &str) -> Option<&'a str> {
    let mut matches = tags.iter().filter_map(|tag| tag.strip_prefix(prefix));
    let value = matches.next()?;
    matches.next().is_none().then_some(value)
}
fn certificate(subject: Uuid, kind: AuthorKind, public: &str) -> Result<Vec<u8>, HostError> {
    Ok(serde_json::to_vec(&(
        "exomind/subject/1",
        subject,
        kind,
        public,
    ))?)
}
pub(super) fn sign(
    command: &mut CaptureCommand,
    writer: &WriterContext,
    instance: Uuid,
    pair: &Ed25519KeyPair,
) -> Result<(), HostError> {
    let (device, author, kind) = writer.attribution();
    let public = key_text(pair);
    let cert = encode(pair.sign(&certificate(author, kind, &public)?).as_ref());
    command.tags.extend([
        format!("{KEY}{public}"),
        format!("{INSTANCE}{instance}"),
        format!("{CERT}{cert}"),
    ]);
    let signed = Signed {
        domain: "exomind/attribution/1",
        profile: command.profile_id,
        device,
        author,
        kind,
        event: command.event_id,
        occurred_at_ms: command.occurred_at_ms,
        text: &command.text,
        originals: &command.originals,
        tags: command.tags.iter().map(String::as_str).collect(),
    };
    let signature = pair.sign(&serde_json::to_vec(&signed)?);
    command
        .tags
        .push(format!("{SIGN}{}", encode(signature.as_ref())));
    Ok(())
}

pub(super) fn verify(event: &EventRecord) -> Option<(Uuid, &str)> {
    let public = field(&event.tags, KEY)?;
    let key = decode(public).ok()?;
    let verifier = ring::signature::UnparsedPublicKey::new(&ring::signature::ED25519, key);
    let cert = decode(field(&event.tags, CERT)?).ok()?;
    verifier
        .verify(
            &certificate(event.author_id, event.author_kind, public).ok()?,
            &cert,
        )
        .ok()?;
    let instance = parse_id(field(&event.tags, INSTANCE)?).ok()?;
    let signed = Signed {
        domain: "exomind/attribution/1",
        profile: event.profile_id,
        device: event.device_id,
        author: event.author_id,
        kind: event.author_kind,
        event: event.event_id,
        occurred_at_ms: event.occurred_at_ms,
        text: &event.text,
        originals: &event.originals,
        tags: event
            .tags
            .iter()
            .map(String::as_str)
            .filter(|tag| !tag.starts_with(SIGN))
            .collect(),
    };
    verifier
        .verify(
            &serde_json::to_vec(&signed).ok()?,
            &decode(field(&event.tags, SIGN)?).ok()?,
        )
        .ok()?;
    Some((instance, public))
}

pub(super) fn parse_card(event: &EventRecord) -> Option<Member> {
    if !event.tags.iter().any(|tag| tag == CARD) {
        return None;
    }
    let (instance, public) = verify(event)?;
    let name = valid_name(field(&event.tags, "id1.name:")?).ok()?;
    let alias = valid_name(field(&event.tags, "id1.alias:")?).ok()?;
    let revision = field(&event.tags, "id1.rev:")?
        .parse::<u64>()
        .ok()
        .filter(|n| *n > 0)?;
    let program = event.tags.iter().any(|tag| tag == "id1.program");
    if program && event.author_kind != AuthorKind::AgentNote {
        return None;
    }
    Some(Member {
        event_id: event.event_id,
        subject: event.author_id,
        device_id: event.device_id,
        instance_id: instance,
        kind: event.author_kind,
        program,
        name,
        alias,
        revision,
        public_key: public.to_owned(),
        fingerprint: crate::storage::token_hash(public),
        trusted: false,
        active: false,
    })
}

pub(super) fn check_references(
    store: &Resources,
    writer: &WriterContext,
    command: &mut CaptureCommand,
) -> Result<(), HostError> {
    let mut targets = BTreeSet::new();
    let mut spans = Vec::new();
    let mut units = None;
    for tag in &command.tags {
        if tag == "外心交接.v1" || tag.starts_with("id1.") || tag.starts_with("to1:") {
            return Err(HostError::Forbidden);
        }
        let Some(value) = tag.strip_prefix("ref1:") else {
            continue;
        };
        let parts = value.split(':').collect::<Vec<_>>();
        let [kind, target, start, length] = parts.as_slice() else {
            return Err(HostError::InvalidRequest);
        };
        let target = parse_id(target)?;
        let start = start
            .parse::<usize>()
            .map_err(|_| HostError::InvalidRequest)?;
        let length = length
            .parse::<usize>()
            .map_err(|_| HostError::InvalidRequest)?;
        let end = start.checked_add(length).ok_or(HostError::InvalidRequest)?;
        let text = units.get_or_insert_with(|| command.text.encode_utf16().collect::<Vec<_>>());
        let fragment = String::from_utf16(text.get(start..end).ok_or(HostError::InvalidRequest)?)
            .map_err(|_| HostError::InvalidRequest)?;
        if length < 2
            || length > 256
            || fragment.contains(['\n', '\r'])
            || spans
                .iter()
                .any(|&(first, last)| first < end && last > start)
        {
            return Err(HostError::InvalidRequest);
        }
        spans.push((start, end));
        match *kind {
            "member" if fragment.starts_with('@') => {
                if !super::can_address(store, command.profile_id, target)? {
                    return Err(HostError::Forbidden);
                }
                let public: String = store.persistence.auth.query_row(
                    "SELECT public FROM member_seats WHERE profile=?1 AND subject=?2",
                    params![command.profile_id.to_string(), target.to_string()],
                    |row| row.get(0),
                )?;
                targets.insert(super::delivery_tag(target, &public));
            }
            "timeblock" if fragment.starts_with('#') => {
                let id = target
                    .to_string()
                    .parse()
                    .map_err(|_| HostError::InvalidRequest)?;
                if !matches!(
                    store
                        .core
                        .read_timeline_event(writer, command.profile_id, id)?,
                    Some(TimelineItem::Timeblock(_))
                ) {
                    return Err(HostError::NotFound);
                }
            }
            _ => return Err(HostError::InvalidRequest),
        }
    }
    command.tags.extend(targets);
    Ok(())
}
