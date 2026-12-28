//! Native record organization commands for the Beta renderer.
//!
//! Corrections append a separate fact under the local human session. Tagged
//! reads only filter the selected profile's capture page.

use super::{windows_book, work, Failure, NativeState};
use exomind_beta_host::members::{Directory, MemberAction, MemberResult};
use exomind_core::{
    CorrectionEntry, CorrectionPage, EventId, EventPage, EventQuery, ProfileId, Receipt,
    RecordCorrectionCommand,
};
use std::sync::Arc;
use tauri::{State, WebviewWindow};

#[tauri::command]
pub(super) async fn beta_members(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
) -> Result<Directory, Failure> {
    let access = windows_book::workspace(&window, state.inner())?;
    work(state.inner(), move |state| {
        state
            .host
            .members(&state.human_for(&access, profile_id)?, profile_id)
    })
    .await
}

#[tauri::command]
pub(super) async fn beta_member_action(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
    action: MemberAction,
    window_binding: Option<uuid::Uuid>,
) -> Result<MemberResult, Failure> {
    windows_book::commands::manage_member(
        &window,
        state.inner(),
        profile_id,
        action,
        window_binding,
    )
    .await
}

#[tauri::command]
pub(super) async fn beta_mentions(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
    query: EventQuery,
) -> Result<EventPage, Failure> {
    let access = windows_book::workspace(&window, state.inner())?;
    work(state.inner(), move |state| {
        state
            .host
            .mentions(&state.human_for(&access, profile_id)?, profile_id, &query)
    })
    .await
}

#[tauri::command]
pub(super) async fn beta_verified_authors(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
    ids: Vec<EventId>,
) -> Result<Vec<EventId>, Failure> {
    let access = windows_book::workspace(&window, state.inner())?;
    work(state.inner(), move |state| {
        state
            .host
            .verified_authors(&state.human_for(&access, profile_id)?, profile_id, &ids)
    })
    .await
}

#[tauri::command]
pub(super) async fn beta_events_page_with_tag(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
    query: EventQuery,
    tag: Option<String>,
) -> Result<EventPage, Failure> {
    let access = windows_book::workspace(&window, state.inner())?;
    work(state.inner(), move |state| {
        let human = state.human_for(&access, profile_id)?;
        state
            .host
            .events_page_with_tag(&human, profile_id, &query, tag.as_deref())
    })
    .await
}

#[tauri::command]
pub(super) async fn beta_record_correction(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    command: RecordCorrectionCommand,
    window_binding: Option<uuid::Uuid>,
) -> Result<Receipt, Failure> {
    let access = windows_book::workspace(&window, state.inner())?;
    access.check_binding(window_binding)?;
    let receipt = work(state.inner(), move |state| {
        let human = state.human_for(&access, command.profile_id)?;
        state.host.record_correction(&human, &command)
    })
    .await?;
    windows_book::committed(&window, &state, receipt.profile_id);
    Ok(receipt)
}

#[tauri::command]
pub(super) async fn beta_correction_event(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
    event_id: EventId,
) -> Result<Option<CorrectionEntry>, Failure> {
    let access = windows_book::workspace(&window, state.inner())?;
    work(state.inner(), move |state| {
        let human = state.human_for(&access, profile_id)?;
        state.host.correction_event(&human, profile_id, event_id)
    })
    .await
}

#[tauri::command]
pub(super) async fn beta_corrections_page(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
    query: EventQuery,
    target_event_id: Option<EventId>,
) -> Result<CorrectionPage, Failure> {
    let access = windows_book::workspace(&window, state.inner())?;
    work(state.inner(), move |state| {
        let human = state.human_for(&access, profile_id)?;
        match target_event_id {
            Some(target) => state
                .host
                .corrections_page_for_target(&human, profile_id, &query, target),
            None => state.host.corrections_page(&human, profile_id, &query),
        }
    })
    .await
}
