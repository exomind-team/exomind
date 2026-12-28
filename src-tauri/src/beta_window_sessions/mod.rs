//! A data root has one Host. Windows hold revocable presentations, not additional Hosts.
use super::{Failure, NativeState};
use exomind_core::ProfileId;
use serde::Serialize;
use std::collections::BTreeMap;
use uuid::Uuid;

pub(super) mod commands;
#[cfg(desktop)]
pub(super) use commands::open_secondary;
pub(super) use commands::{close_requested, committed, destroyed, registered, workspace};
#[cfg(test)]
mod tests;

fn stale() -> Failure {
    Failure {
        code: "window_changed",
        message: "窗口或登录身份已变化，请重新选择。",
    }
}
fn denied() -> Failure {
    Failure {
        code: "forbidden",
        message: "此窗口不能使用该会话。",
    }
}
fn occupied() -> Failure {
    Failure {
        code: "already_open",
        message: "这个身份已在另一窗口登录，请回到该窗口或接替它。",
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
struct Login {
    profile: ProfileId,
    subject: Uuid,
    name: Option<String>,
    local: bool,
}
impl Login {
    fn same(&self, other: &Self) -> bool {
        self.profile == other.profile && self.subject == other.subject
    }
}
#[derive(Clone, Serialize)]
struct Active {
    id: Uuid,
    // Stable across profile selection, invalidated when a WebView gives up its workspace.
    binding: Uuid,
    primary: bool,
    login: Option<Login>,
    #[serde(skip)]
    session: Option<exomind_beta_host::Session>,
}
struct Slot {
    number: u64,
    active: Option<Active>,
    waiting: Option<Uuid>,
    notice: Option<&'static str>,
}
struct Transfer {
    ticket: Uuid,
    from: String,
    to: Option<String>,
    close: bool,
}
#[derive(Default)]
struct Effect {
    close: bool,
    focus: Option<String>,
}

/// Captured before queuing blocking work. A label alone can be reused after a handover.
pub(super) struct Access {
    label: String,
    id: Uuid,
    binding: Uuid,
    primary: bool,
}
impl Access {
    pub(super) fn check_binding(&self, binding: Option<Uuid>) -> Result<(), Failure> {
        if binding == Some(self.binding) || (cfg!(mobile) && binding.is_none() && self.primary) {
            return Ok(());
        }
        Err(stale())
    }
}

pub(super) struct Book {
    slots: BTreeMap<String, Slot>,
    next: u64,
    revision: u64,
    transfer: Option<Transfer>,
    changing_identity: bool,
}
impl Default for Book {
    fn default() -> Self {
        let primary = Active {
            id: Uuid::new_v4(),
            binding: Uuid::new_v4(),
            primary: true,
            login: None,
            session: None,
        };
        let first = Slot {
            number: 1,
            active: Some(primary),
            waiting: None,
            notice: None,
        };
        Self {
            slots: BTreeMap::from([("main".into(), first)]),
            next: 2,
            revision: 1,
            transfer: None,
            changing_identity: false,
        }
    }
}
impl Book {
    pub(super) fn register(&mut self, label: &str) -> Result<u64, Failure> {
        if self.slots.contains_key(label) || self.slots.len() >= 16 {
            return Err(stale());
        }
        let number = self.next;
        self.next += 1;
        self.slots.insert(
            label.into(),
            Slot {
                number,
                active: None,
                waiting: None,
                notice: None,
            },
        );
        Ok(number)
    }
    fn active(&self, label: &str) -> Result<&Active, Failure> {
        self.slots
            .get(label)
            .and_then(|s| s.active.as_ref())
            .ok_or_else(denied)
    }
    fn access(&self, label: &str) -> Result<Access, Failure> {
        let active = self.active(label)?;
        Ok(Access {
            label: label.into(),
            id: active.id,
            binding: active.binding,
            primary: active.primary,
        })
    }
    fn resolve(&self, access: &Access) -> Result<&Active, Failure> {
        let active = self.active(&access.label)?;
        if active.id != access.id {
            return Err(stale());
        }
        Ok(active)
    }
    fn vacant(&self, label: &str) -> Result<(), Failure> {
        if self.slots.get(label).is_some_and(|s| s.active.is_none()) {
            Ok(())
        } else {
            Err(denied())
        }
    }
    fn owner(&self, id: Uuid) -> Result<String, Failure> {
        self.slots
            .iter()
            .find(|(_, s)| s.active.as_ref().is_some_and(|a| a.id == id))
            .map(|(label, _)| label.clone())
            .ok_or_else(stale)
    }
    pub(super) fn is_primary(&self, label: &str) -> bool {
        self.active(label).is_ok_and(|a| a.primary)
    }
    pub(super) fn primary(&self) -> Option<String> {
        self.slots
            .keys()
            .find(|label| self.is_primary(label))
            .cloned()
    }
    fn others<'a>(&'a self, label: &'a str) -> impl Iterator<Item = &'a Login> {
        self.slots
            .iter()
            .filter(move |(name, _)| name.as_str() != label)
            .filter_map(|(_, slot)| slot.active.as_ref()?.login.as_ref())
    }
    fn available(&self, label: &str, login: &Login) -> Result<(), Failure> {
        if self.changing_identity {
            return Err(stale());
        }
        if self.others(label).any(|other| other.same(login)) {
            return Err(occupied());
        }
        Ok(())
    }
    // Freeze admissions, not the mutex or Host, while the authorized identity changes.
    fn reserve_change(
        &mut self,
        access: &Access,
        profile: ProfileId,
    ) -> Result<Vec<Uuid>, Failure> {
        let current = self.resolve(access)?;
        if !current.primary
            || current
                .login
                .as_ref()
                .is_some_and(|login| login.profile != profile)
        {
            return Err(denied());
        }
        if self.changing_identity || self.transfer.is_some() {
            return Err(stale());
        }
        self.changing_identity = true;
        Ok(self
            .others(&access.label)
            .filter(|login| login.profile == profile)
            .map(|login| login.subject)
            .collect())
    }
    fn clear_waiters(&mut self, id: Uuid) {
        for slot in self.slots.values_mut().filter(|s| s.waiting == Some(id)) {
            slot.waiting = None;
            slot.notice = Some("原会话已变化，请重新选择。");
        }
    }
    fn announce(&mut self, label: &str, login: Login) -> Result<(), Failure> {
        if !self.is_primary(label) {
            return Err(denied());
        }
        self.available(label, &login)?;
        let active = self.active(label)?;
        let changed = active.login.as_ref().is_some_and(|old| !login.same(old));
        if changed {
            if self.transfer.as_ref().is_some_and(|t| t.from == label) {
                return Err(stale());
            }
            self.clear_waiters(active.id);
        }
        let active = self.slots.get_mut(label).unwrap().active.as_mut().unwrap();
        if changed {
            active.id = Uuid::new_v4();
        }
        active.login = Some(login);
        Ok(())
    }
    fn admit(&mut self, label: &str, login: Login) -> Result<(), Failure> {
        self.vacant(label)?;
        self.available(label, &login)?;
        if self.slots.values().any(|s| {
            s.active
                .as_ref()
                .is_some_and(|a| a.primary && a.login.is_none())
        }) || self
            .transfer
            .as_ref()
            .is_some_and(|t| t.to.as_deref() == Some(label))
        {
            return Err(stale());
        }
        let slot = self.slots.get_mut(label).unwrap();
        slot.active = Some(Active {
            id: Uuid::new_v4(),
            binding: Uuid::new_v4(),
            primary: false,
            login: Some(login),
            session: None,
        });
        slot.waiting = None;
        slot.notice = None;
        Ok(())
    }
    fn wait(&mut self, label: &str, id: Uuid) -> Result<(), Failure> {
        self.vacant(label)?;
        let from = self.owner(id)?;
        if self.active(&from)?.login.is_none()
            || self
                .transfer
                .as_ref()
                .is_some_and(|t| t.from == from || t.to.as_deref() == Some(label))
        {
            return Err(stale());
        }
        if self.waiter(id).is_some_and(|other| other != label) {
            return Err(Failure {
                code: "already_waiting",
                message: "已有另一个窗口在等待该身份。",
            });
        }
        let slot = self.slots.get_mut(label).unwrap();
        slot.waiting = Some(id);
        slot.notice = None;
        Ok(())
    }
    fn cancel(&mut self, label: &str) -> Result<(), Failure> {
        self.vacant(label)?;
        if self
            .transfer
            .as_ref()
            .is_some_and(|t| t.to.as_deref() == Some(label))
        {
            self.transfer = None;
        }
        let slot = self.slots.get_mut(label).unwrap();
        slot.waiting = None;
        slot.notice = None;
        Ok(())
    }
    fn waiter(&self, id: Uuid) -> Option<String> {
        self.slots
            .iter()
            .find(|(_, s)| s.waiting == Some(id))
            .map(|(label, _)| label.clone())
    }
    pub(super) fn needs_release(&self, label: &str) -> bool {
        self.active(label)
            .is_ok_and(|a| !a.primary || self.waiter(a.id).is_some())
    }
    fn begin(&mut self, from: String, to: Option<String>, close: bool) -> Result<Uuid, Failure> {
        if self.transfer.is_some() || self.changing_identity || self.active(&from)?.login.is_none()
        {
            return Err(stale());
        }
        let ticket = Uuid::new_v4();
        self.transfer = Some(Transfer {
            ticket,
            from,
            to,
            close,
        });
        Ok(ticket)
    }
    fn replace(&mut self, label: &str, id: Uuid) -> Result<Uuid, Failure> {
        self.vacant(label)?;
        if self.waiter(id).is_some_and(|other| other != label) {
            return Err(stale());
        }
        self.begin(self.owner(id)?, Some(label.into()), false)
    }
    fn release(&mut self, label: &str, close: bool) -> Result<Uuid, Failure> {
        let current = self.active(label)?;
        let waiter = self.waiter(current.id);
        if current.primary && waiter.is_none() {
            return Err(stale());
        }
        self.begin(label.into(), waiter, close)
    }
    // Only the source can acknowledge the exact ticket after flushing its durable drafts.
    fn finish(&mut self, label: &str, ticket: Uuid, ready: bool) -> Result<Effect, Failure> {
        let t = self.transfer.as_ref().ok_or_else(stale)?;
        if t.from != label || t.ticket != ticket {
            return Err(stale());
        }
        if let Some(to) = &t.to {
            self.vacant(to)?;
        }
        let t = self.transfer.take().unwrap();
        if !ready {
            for (key, slot) in &mut self.slots {
                if key == label || Some(key) == t.to.as_ref() {
                    slot.notice = Some("尚未交接。请在原窗口完成录音或编辑、关闭弹窗，回到「当下」暂存后重试。原会话已保留。");
                }
            }
            return Ok(Effect::default());
        }
        let from = self.slots.get_mut(label).ok_or_else(stale)?;
        let mut active = from.active.take().ok_or_else(stale)?;
        active.id = Uuid::new_v4();
        active.binding = Uuid::new_v4();
        from.notice = None;
        if !t.close && t.to.is_some() {
            from.waiting = Some(active.id);
        }
        if let Some(to) = &t.to {
            let dest = self.slots.get_mut(to).unwrap();
            dest.active = Some(active);
            dest.waiting = None;
            dest.notice = None;
        }
        if t.close {
            self.slots.remove(label);
        }
        Ok(Effect {
            close: t.close,
            focus: t.to,
        })
    }
    pub(super) fn remove(&mut self, label: &str) {
        if self
            .transfer
            .as_ref()
            .is_some_and(|t| t.from == label || t.to.as_deref() == Some(label))
        {
            self.transfer = None;
        }
        if let Some(active) = self.slots.remove(label).and_then(|s| s.active) {
            self.clear_waiters(active.id);
        }
    }
}
