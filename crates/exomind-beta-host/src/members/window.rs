//! Native-only identity selection. A trusted remote card alone grants no signing rights.
use super::*;
use crate::Authority;

#[derive(Clone, Debug, Serialize)]
pub struct WindowIdentity {
    pub subject: Uuid,
    pub name: Option<String>,
    pub local: bool,
    pub current: bool,
}

pub(crate) fn check_window_subject(
    store: &Resources,
    profile: ProfileId,
    instance: Uuid,
    subject: Uuid,
) -> Result<(), HostError> {
    if store.core.local_human(profile)?.attribution().1 == subject {
        return Ok(());
    }
    let private =
        vault::load(&store.persistence, subject, AuthorKind::Human)?.ok_or(HostError::Forbidden)?;
    if !trusted(
        store,
        profile,
        subject,
        AuthorKind::Human,
        store.core.device_id(),
        instance,
        &key_text(&private.pair()?),
    )? {
        return Err(HostError::Forbidden);
    }
    Ok(())
}

impl BetaHost {
    /// Listing a chooser must not issue a new human grant or change member_login.
    pub fn window_identities(
        &self,
        owner: &Session,
        profile: ProfileId,
    ) -> Result<Vec<WindowIdentity>, HostError> {
        self.owner(owner)?;
        let state = self.active_state()?;
        let store = resources(&state)?;
        let writer = store.core.local_human(profile)?;
        let (device, local, _) = writer.attribution();
        let auth = &store.persistence.auth;
        let current: Option<String> = auth
            .query_row(
                "SELECT subject FROM member_login WHERE profile=?1",
                [profile.to_string()],
                |row| row.get(0),
            )
            .optional()?;
        let current = current
            .as_deref()
            .map(parse_id)
            .transpose()?
            .unwrap_or(local);
        let cards = directory(store, &writer, profile, self.instance_id, None)?;
        let mut subjects = vec![local];
        let mut stmt = auth.prepare(
            "SELECT s.subject FROM member_seats s JOIN member_devices d USING(profile,subject)
             JOIN member_keys k ON k.id=s.subject AND k.kind=s.kind AND k.public=s.public
             WHERE s.profile=?1 AND s.kind='human' AND d.device=?2 AND d.instance=?3 AND s.subject<>?4
             ORDER BY s.subject")?;
        for row in stmt.query_map(
            params![
                profile.to_string(),
                device.to_string(),
                self.instance_id.to_string(),
                local.to_string()
            ],
            |row| row.get::<_, String>(0),
        )? {
            subjects.push(parse_id(&row?)?);
        }
        Ok(subjects
            .into_iter()
            .map(|subject| {
                let name = cards
                    .members
                    .iter()
                    .filter(|c| {
                        c.subject == subject && c.kind == AuthorKind::Human && c.trusted && c.active
                    })
                    .max_by_key(|c| (c.device_id == device, c.revision))
                    .map(|c| c.alias.clone());
                WindowIdentity {
                    subject,
                    name,
                    local: subject == local,
                    current: subject == current,
                }
            })
            .collect())
    }

    /// Reuse the native grant, pin the writer on a private clone, and keep the
    /// first window's saved login and external sessions unchanged.
    pub fn window_identity(
        &self,
        owner: &Session,
        native: &Session,
        profile: ProfileId,
        subject: Uuid,
    ) -> Result<Session, HostError> {
        self.owner(owner)?;
        let state = self.active_state()?;
        let store = resources(&state)?;
        let Authority::Grant(id) = native.authority else {
            return Err(HostError::Forbidden);
        };
        let internal: bool = store.persistence.auth.query_row(
            "SELECT EXISTS(SELECT 1 FROM member_native WHERE grant_id=?1)",
            [id.to_string()],
            |row| row.get(0),
        )?;
        if !internal || native.window_subject.is_some() {
            return Err(HostError::Forbidden);
        }
        let session = Session {
            window_subject: Some(subject),
            ..native.clone()
        };
        self.profile_authority(store, &session, profile, true)?;
        Ok(session)
    }
}
