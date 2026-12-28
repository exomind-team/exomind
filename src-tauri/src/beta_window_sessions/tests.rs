use super::*;

fn choice(profile: ProfileId, subject: Uuid) -> Login {
    Login {
        profile,
        subject,
        name: Some("同名".into()),
        local: true,
    }
}
fn windows() -> Book {
    let mut book = Book::default();
    book.register("b").unwrap();
    book.register("c").unwrap();
    book.announce("main", choice(ProfileId::new(), Uuid::new_v4()))
        .unwrap();
    book
}

#[test]
fn restoring_primary_has_priority_before_first_announcement() {
    let mut book = Book::default();
    book.register("b").unwrap();
    let login = choice(ProfileId::new(), Uuid::new_v4());
    let id = book.active("main").unwrap().id;
    assert!(book.admit("b", login.clone()).is_err());
    assert!(book.wait("b", id).is_err());
    assert!(book.replace("b", id).is_err());
    book.announce("main", login.clone()).unwrap();
    assert!(book.admit("b", login).is_err());
}

#[test]
fn third_window_cannot_start_waiting_on_a_retiring_id() {
    let mut book = windows();
    let first = book.active("main").unwrap().id;
    let ticket = book.replace("b", first).unwrap();
    assert!(book.wait("c", first).is_err());
    book.finish("main", ticket, true).unwrap();
    assert_eq!(book.waiter(first), None);
    let new_id = book.active("b").unwrap().id;
    let close = book.release("b", true).unwrap();
    book.cancel("main").unwrap();
    assert!(book.finish("b", close, true).is_err());
    assert_eq!(book.active("b").unwrap().id, new_id);
}

#[test]
fn close_with_a_waiter_hands_over_once_after_flush_and_never_to_a_cancelled_waiter() {
    let mut book = windows();
    let first = book.active("main").unwrap().clone();
    book.wait("b", first.id).unwrap();
    book.cancel("b").unwrap();
    assert!(!book.needs_release("main"));
    book.wait("c", first.id).unwrap();
    let request = book.release("main", true).unwrap();
    assert!(book.is_primary("main"));
    assert!(book.active("c").is_err());
    assert!(book.finish("b", request, true).is_err());
    let result = book.finish("main", request, true).unwrap();
    assert!(result.close);
    assert_eq!(result.focus.as_deref(), Some("c"));
    assert!(book.is_primary("c"));
    assert_eq!(book.active("c").unwrap().login, first.login);
    assert!(book.active("b").is_err());
    assert!(book.finish("main", request, true).is_err());
}

#[test]
fn replace_returns_the_previous_owner_to_waiting_and_refusal_keeps_the_writer() {
    let mut book = windows();
    let first = book.active("main").unwrap().id;
    let request = book.replace("b", first).unwrap();
    assert!(book.replace("c", first).is_err());
    book.finish("main", request, false).unwrap();
    assert!(book.is_primary("main"));
    let request = book.replace("b", first).unwrap();
    book.finish("main", request, true).unwrap();
    assert!(book.is_primary("b"));
    assert!(!book.is_primary("main"));
    assert!(book.needs_release("b"));
    assert!(book.replace("c", first).is_err());
    let close = book.release("b", true).unwrap();
    book.finish("b", close, true).unwrap();
    assert!(book.is_primary("main"));
}

#[test]
fn queued_access_cannot_follow_a_window_to_its_next_login() {
    let mut book = windows();
    let first = book.access("main").unwrap();
    assert!(first.check_binding(Some(first.binding)).is_ok());
    #[cfg(desktop)]
    assert!(first.check_binding(None).is_err());
    let profile = book
        .resolve(&first)
        .unwrap()
        .login
        .as_ref()
        .unwrap()
        .profile;
    let second = choice(profile, Uuid::new_v4());
    book.admit("b", second.clone()).unwrap();
    let access = book.access("b").unwrap();
    assert_eq!(
        book.reserve_change(&first, profile).unwrap(),
        vec![second.subject]
    );
    assert!(book.admit("c", choice(profile, Uuid::new_v4())).is_err());
    assert!(book.replace("c", first.id).is_err());
    book.changing_identity = false;
    let ticket = book.release("b", false).unwrap();
    book.finish("b", ticket, true).unwrap();
    book.admit("b", second).unwrap();
    assert!(book.resolve(&access).is_err());
    assert!(book
        .access("b")
        .unwrap()
        .check_binding(Some(access.binding))
        .is_err());
    assert!(book.access("b").unwrap().check_binding(None).is_err());
    book.announce("main", choice(profile, Uuid::new_v4()))
        .unwrap();
    assert!(book.resolve(&first).is_err());
}

#[test]
fn concurrent_windows_require_distinct_profile_subject_pairs_and_stale_requests_lose_authority() {
    let mut book = windows();
    let login = book.active("main").unwrap().login.clone().unwrap();
    assert!(book.admit("b", login.clone()).is_err());
    let other = choice(login.profile, Uuid::new_v4());
    book.admit("b", other.clone()).unwrap();
    assert!(!book.is_primary("b"));
    assert!(book.admit("c", other.clone()).is_err());
    let request = book.replace("c", book.active("b").unwrap().id).unwrap();
    book.remove("c");
    assert!(book.finish("b", request, true).is_err());
    assert_eq!(book.active("b").unwrap().login.as_ref(), Some(&other));
    book.register("d").unwrap();
    book.wait("d", book.active("main").unwrap().id).unwrap();
    book.announce("main", choice(ProfileId::new(), login.subject))
        .unwrap();
    assert!(!book.needs_release("main"));
    assert!(book.active("d").is_err());
}
