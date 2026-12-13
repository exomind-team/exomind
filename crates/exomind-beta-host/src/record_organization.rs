use crate::{BetaHost, GrantKind, HostError, Session, context, resources};
use exomind_core::{
    CorrectionEntry, CorrectionPage, EventId, EventPage, EventQuery, ProfileId, Receipt,
    RecordCorrectionCommand,
};

impl BetaHost {
    pub fn events_page_with_tag(
        &self,
        session: &Session,
        profile: ProfileId,
        query: &EventQuery,
        tag: Option<&str>,
    ) -> Result<EventPage, HostError> {
        let state = self.active_state()?;
        let resources = resources(&state)?;
        let authority = self.profile_authority(resources, session, profile, false)?;
        let context = context(&resources.core, &authority)?;
        Ok(resources
            .core
            .events_page_with_tag(&context, profile, query, tag)?)
    }

    pub fn record_correction(
        &self,
        session: &Session,
        command: &RecordCorrectionCommand,
    ) -> Result<Receipt, HostError> {
        let state = self.active_state()?;
        let resources = resources(&state)?;
        let authority = self.profile_authority(resources, session, command.profile_id, true)?;
        if authority.kind != GrantKind::Human {
            return Err(HostError::Forbidden);
        }
        let context = context(&resources.core, &authority)?;
        let receipt = resources.core.record_correction(&context, command)?;
        self.peers.committed(&receipt);
        Ok(receipt)
    }

    /// Read one exact correction for a granted profile. Read grants can inspect
    /// the immutable fact; the owner session has no implicit profile data grant.
    pub fn correction_event(
        &self,
        session: &Session,
        profile: ProfileId,
        event_id: EventId,
    ) -> Result<Option<CorrectionEntry>, HostError> {
        let state = self.active_state()?;
        let resources = resources(&state)?;
        let authority = self.profile_authority(resources, session, profile, false)?;
        let context = context(&resources.core, &authority)?;
        Ok(resources
            .core
            .correction_event(&context, profile, event_id)?)
    }

    pub fn corrections_page(
        &self,
        session: &Session,
        profile: ProfileId,
        query: &EventQuery,
    ) -> Result<CorrectionPage, HostError> {
        let state = self.active_state()?;
        let resources = resources(&state)?;
        let authority = self.profile_authority(resources, session, profile, false)?;
        let context = context(&resources.core, &authority)?;
        Ok(resources.core.corrections_page(&context, profile, query)?)
    }

    pub fn corrections_page_for_target(
        &self,
        session: &Session,
        profile: ProfileId,
        query: &EventQuery,
        target_event_id: EventId,
    ) -> Result<CorrectionPage, HostError> {
        let state = self.active_state()?;
        let resources = resources(&state)?;
        let authority = self.profile_authority(resources, session, profile, false)?;
        let context = context(&resources.core, &authority)?;
        Ok(resources
            .core
            .corrections_page_for_target(&context, profile, query, target_event_id)?)
    }
}
