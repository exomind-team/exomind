use super::*;
use crate::beta_native::{trusted_url, trusted_window, work};
use exomind_beta_host::{members::WindowIdentity, HostError, Session};
use exomind_core::ProfileInfo;
use serde::Deserialize;
use std::sync::{atomic::Ordering, Arc, MutexGuard};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};

#[derive(Serialize)]
pub(crate) struct View {
    revision: u64,
    number: u64,
    active: Option<Active>,
    waiting: Option<Uuid>,
    sessions: Vec<(u64, Active)>,
    notice: Option<&'static str>,
    release: Option<Uuid>,
    taking: bool,
}
impl NativeState {
    fn book(&self) -> Result<MutexGuard<'_, Book>, Failure> {
        self.window_sessions.lock().map_err(|_| denied())
    }
    pub(in crate::beta_native) fn human_for(
        &self,
        access: &Access,
        profile: ProfileId,
    ) -> Result<Session, HostError> {
        let active = self
            .window_sessions
            .lock()
            .map_err(|_| HostError::StatePoisoned)?
            .resolve(access)
            .map_err(|_| HostError::Forbidden)?
            .clone();
        if active.primary {
            let human = self.human(profile)?;
            if let Some(login) = active.login.filter(|login| login.profile == profile) {
                return self
                    .host
                    .window_identity(&self.owner, &human, profile, login.subject);
            }
            // Mobile and primary-only cross-profile reads use the saved login.
            return Ok(human);
        }
        if active.login.is_some_and(|login| login.profile == profile) {
            return active.session.ok_or(HostError::Forbidden);
        }
        Err(HostError::Forbidden)
    }
    pub(in crate::beta_native) fn intent_session(
        &self,
        access: &Access,
    ) -> Result<Option<(ProfileId, Session)>, HostError> {
        let book = self
            .window_sessions
            .lock()
            .map_err(|_| HostError::StatePoisoned)?;
        let active = book.resolve(access).map_err(|_| HostError::Forbidden)?;
        if active.primary {
            return Ok(None);
        }
        let login = active.login.as_ref().ok_or(HostError::Forbidden)?;
        Ok(Some((
            login.profile,
            active.session.clone().ok_or(HostError::Forbidden)?,
        )))
    }
}

pub(in crate::beta_native) fn registered(
    window: &WebviewWindow,
    state: &NativeState,
) -> Result<(), Failure> {
    if !state.closing.load(Ordering::Acquire)
        && state.book()?.slots.contains_key(window.label())
        && window
            .url()
            .is_ok_and(|url| trusted_url(&url, state.dev_origin.as_ref()))
    {
        Ok(())
    } else {
        Err(denied())
    }
}
pub(in crate::beta_native) fn workspace(
    window: &WebviewWindow,
    state: &NativeState,
) -> Result<Access, Failure> {
    registered(window, state)?;
    state.book()?.access(window.label())
}

// Invalidate other views of the same profile only. Never send record bodies or
// refresh the submitting editor before its own receipt is reconciled.
pub(in crate::beta_native) fn committed(
    window: &WebviewWindow,
    state: &NativeState,
    profile: ProfileId,
) {
    let Ok(book) = state.book() else { return };
    let recipients = book
        .slots
        .iter()
        .filter_map(|(label, slot)| {
            let login = slot.active.as_ref()?.login.as_ref()?;
            (label != window.label() && login.profile == profile).then(|| label.clone())
        })
        .collect::<Vec<_>>();
    drop(book);
    for label in recipients {
        let _ = window.emit_to(
            label,
            "beta-workspace-committed",
            serde_json::json!({"profile_id":profile}),
        );
    }
}

pub(in crate::beta_native) async fn manage_member(
    window: &WebviewWindow,
    state: &Arc<NativeState>,
    profile: ProfileId,
    action: exomind_beta_host::members::MemberAction,
    binding: Option<Uuid>,
) -> Result<exomind_beta_host::members::MemberResult, Failure> {
    use exomind_beta_host::members::MemberAction;
    trusted_window(window, state)?;
    let access = state.book()?.access(window.label())?;
    access.check_binding(binding)?;
    let refresh = cfg!(desktop)
        && matches!(
            action,
            MemberAction::LocalIdentity
                | MemberAction::AcceptLogin { .. }
                | MemberAction::Publish { .. }
        );
    let output = work(state, move |s| {
        let human = s.human(profile)?;
        if !refresh {
            s.book()
                .and_then(|b| b.resolve(&access).map(|_| ()))
                .map_err(|_| HostError::Forbidden)?;
            return s
                .host
                .manage_member(&s.owner, &human, profile, action)
                .map(Ok);
        }
        let taken = match s
            .window_sessions
            .lock()
            .map_err(|_| HostError::StatePoisoned)?
            .reserve_change(&access, profile)
        {
            Ok(taken) => taken,
            Err(error) => return Ok(Err(error)),
        };
        let local = matches!(action, MemberAction::LocalIdentity);
        let mut target = None;
        let result = s
            .host
            .manage_member_if(&s.owner, &human, profile, action, |subject| {
                target = Some(subject);
                !taken.contains(&subject)
            });
        let identity = result
            .as_ref()
            .ok()
            .and_then(|_| s.host.window_identities(&s.owner, profile).ok())
            .and_then(|list| list.into_iter().find(|identity| identity.current));
        let mut book = s
            .window_sessions
            .lock()
            .map_err(|_| HostError::StatePoisoned)?;
        book.changing_identity = false;
        if target.is_some_and(|subject| taken.contains(&subject)) {
            return Ok(Err(occupied()));
        }
        let output = result?;
        // A card lookup failure must not resurrect the previous writer after commit.
        let login = identity
            .map(|i| Login {
                profile,
                subject: i.subject,
                name: i.name,
                local: i.local,
            })
            .or_else(|| {
                target.map(|subject| Login {
                    profile,
                    subject,
                    name: None,
                    local,
                })
            });
        if let Some(login) = login {
            if let Err(error) = book.announce(&access.label, login) {
                return Ok(Err(error));
            }
        }
        Ok(Ok(output))
    })
    .await??;
    if refresh {
        changed(window.app_handle(), state);
        committed(window, state, profile);
    }
    Ok(output)
}

fn changed(app: &AppHandle, state: &NativeState) {
    if let Ok(mut book) = state.book() {
        book.revision += 1;
    }
    // Only a wake-up. No login metadata is broadcast to other WebViews.
    let _ = app.emit("beta-window-changed", ());
}
fn arm_timeout(app: &AppHandle, ticket: Uuid) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(15)).await;
        let Some(state) = app.try_state::<Arc<NativeState>>() else {
            return;
        };
        let aborted = state.book().is_ok_and(|mut book| {
            let Some(t) = &book.transfer else {
                return false;
            };
            let from = t.from.clone();
            book.finish(&from, ticket, false).is_ok()
        });
        if aborted {
            changed(&app, &state);
        }
    });
}
#[tauri::command]
pub(crate) async fn beta_window_state(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
) -> Result<View, Failure> {
    registered(&window, &state)?;
    let book = state.book()?;
    let slot = book.slots.get(window.label()).ok_or_else(denied)?;
    let mut sessions = book
        .slots
        .values()
        .filter_map(|s| Some((s.number, s.active.clone()?)))
        .collect::<Vec<_>>();
    sessions.sort_by_key(|(number, a)| (!a.primary, *number));
    let pending = book.transfer.as_ref();
    Ok(View {
        revision: book.revision,
        number: slot.number,
        active: slot.active.clone(),
        waiting: slot.waiting,
        sessions,
        notice: slot.notice,
        release: pending
            .filter(|t| t.from == window.label())
            .map(|t| t.ticket),
        taking: pending.is_some_and(|t| t.to.as_deref() == Some(window.label())),
    })
}
#[tauri::command]
pub(crate) async fn beta_window_profiles(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
) -> Result<Vec<ProfileInfo>, Failure> {
    registered(&window, &state)?;
    work(&state, |s| s.host.profiles(&s.owner)).await
}
#[tauri::command]
pub(crate) async fn beta_window_identities(
    window: WebviewWindow,
    state: State<'_, Arc<NativeState>>,
    profile_id: ProfileId,
) -> Result<Vec<WindowIdentity>, Failure> {
    registered(&window, &state)?;
    state.book()?.vacant(window.label())?;
    work(&state, move |s| {
        s.host.window_identities(&s.owner, profile_id)
    })
    .await
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Action {
    Announce { profile: ProfileId },
    Login { profile: ProfileId, subject: Uuid },
    Wait { id: Uuid },
    Replace { id: Uuid },
    Cancel,
    Release,
    Finish { ticket: Uuid, ready: bool },
    Dismiss,
    Focus { id: Uuid },
    New,
}

#[tauri::command]
pub(crate) async fn beta_window_action(
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, Arc<NativeState>>,
    action: Action,
) -> Result<(), Failure> {
    registered(&window, &state)?;
    let label = window.label();
    let mut effect = Effect::default();
    let mut ticket = None;
    match action {
        Action::Announce { profile } => {
            trusted_window(&window, &state)?;
            let access = state.book()?.access(label)?;
            let identity = work(&state, move |s| {
                s.host
                    .window_identities(&s.owner, profile)?
                    .into_iter()
                    .find(|i| i.current)
                    .ok_or(HostError::Forbidden)
            })
            .await?;
            let login = Login {
                profile,
                subject: identity.subject,
                name: identity.name,
                local: identity.local,
            };
            let mut book = state.book()?;
            book.resolve(&access)?;
            book.announce(label, login)?;
        }
        Action::Login { profile, subject } => {
            state.book()?.vacant(label)?;
            let (identity, session) = work(&state, move |s| {
                let identity = s
                    .host
                    .window_identities(&s.owner, profile)?
                    .into_iter()
                    .find(|i| i.subject == subject)
                    .ok_or(HostError::Forbidden)?;
                let session =
                    s.host
                        .window_identity(&s.owner, &s.human(profile)?, profile, subject)?;
                Ok((identity, session))
            })
            .await?;
            let mut book = state.book()?;
            book.admit(
                label,
                Login {
                    profile,
                    subject,
                    name: identity.name,
                    local: identity.local,
                },
            )?;
            book.slots
                .get_mut(label)
                .unwrap()
                .active
                .as_mut()
                .unwrap()
                .session = Some(session);
        }
        Action::Wait { id } => state.book()?.wait(label, id)?,
        Action::Replace { id } => ticket = Some(state.book()?.replace(label, id)?),
        Action::Cancel => state.book()?.cancel(label)?,
        Action::Release => ticket = Some(state.book()?.release(label, false)?),
        Action::Finish { ticket, ready } => effect = state.book()?.finish(label, ticket, ready)?,
        Action::Dismiss => state.book()?.slots.get_mut(label).ok_or_else(stale)?.notice = None,
        Action::Focus { id } => effect.focus = Some(state.book()?.owner(id)?),
        Action::New => {
            workspace(&window, &state)?;
            #[cfg(desktop)]
            return open_secondary(&app).map_err(|_| stale());
            #[cfg(mobile)]
            return Err(denied());
        }
    }
    if let Some(ticket) = ticket {
        arm_timeout(&app, ticket);
    }
    changed(&app, &state);
    #[cfg(desktop)]
    if let Some(to) = effect.focus {
        if let Some(target) = app.get_webview_window(&to) {
            crate::system_tray::restore_main_window(&target).map_err(|_| stale())?;
        }
    }
    if effect.close {
        window.destroy().map_err(|_| stale())?;
    }
    Ok(())
}

#[cfg(desktop)]
pub(in crate::beta_native) fn open_secondary(app: &AppHandle) -> Result<(), Failure> {
    let state = app.try_state::<Arc<NativeState>>().ok_or_else(stale)?;
    if state.closing.load(Ordering::Acquire) {
        return Err(stale());
    }
    let label = format!("beta-session-{}", Uuid::new_v4().simple());
    let number = state.book()?.register(&label)?;
    let mut builder =
        tauri::WebviewWindowBuilder::new(app, &label, tauri::WebviewUrl::App("beta.html".into()))
            .title(format!("外心 · 窗口 {number}"))
            .inner_size(900.0, 720.0)
            .min_inner_size(320.0, 440.0);
    if let Some(directory) = crate::dev_instance_paths::resolve_main_webview_data_dir() {
        builder = builder.data_directory(directory);
    }
    let window = builder.build().map_err(|_| {
        if let Ok(mut book) = state.book() {
            book.remove(&label);
        }
        stale()
    })?;
    let _ = super::super::window_icon::install(&window);
    let _ = window.set_focus();
    changed(app, &state);
    Ok(())
}

pub(in crate::beta_native) fn close_requested(
    app: &AppHandle,
    state: &NativeState,
    label: &str,
    api: &tauri::CloseRequestApi,
) -> bool {
    let Ok(mut book) = state.book() else {
        return false;
    };
    if !book.needs_release(label) {
        return book.is_primary(label);
    }
    api.prevent_close();
    let ticket = book.release(label, true);
    drop(book);
    if let Ok(ticket) = ticket {
        arm_timeout(app, ticket);
    } else if let Ok(mut book) = state.book() {
        if let Some(slot) = book.slots.get_mut(label) {
            slot.notice = Some("另一次交接或身份更新还在进行，请稍后再关闭此窗口。");
        }
    }
    changed(app, state);
    false
}
pub(in crate::beta_native) fn destroyed(app: &AppHandle, state: &NativeState, label: &str) {
    if let Ok(mut book) = state.book() {
        book.remove(label);
    }
    changed(app, state);
}
