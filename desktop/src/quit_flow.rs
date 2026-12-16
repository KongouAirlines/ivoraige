#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum StopResult {
    Stopped,
    Blocked,
    Changed,
    Pending,
    Unconfirmed,
    Unknown,
}

impl StopResult {
    pub(crate) fn from_code(code: Option<i32>) -> Self {
        match code {
            Some(0) => Self::Stopped,
            Some(4) => Self::Blocked,
            Some(5) => Self::Changed,
            Some(6) => Self::Pending,
            Some(7) => Self::Unconfirmed,
            _ => Self::Unknown,
        }
    }

    pub(crate) fn reason(self) -> (&'static str, &'static str) {
        match self {
            Self::Blocked => (
                "The host reported that it could not stop safely.",
                "后台报告目前无法安全停止。",
            ),
            Self::Changed => (
                "The host changed since this desktop connected. Reopen the desktop to control the new host.",
                "桌面连接后后台已换代。重新打开桌面即可控制新后台。",
            ),
            Self::Pending => (
                "The host accepted the request. It may still stop while the desktop stays open.",
                "后台已受理请求。即使保留桌面窗口，后台仍可能随后停止。",
            ),
            Self::Unconfirmed => (
                "The host released the store, but clean shutdown could not be confirmed.",
                "后台已释放数据目录写锁，但未确认清理完成。",
            ),
            _ => (
                "The host did not confirm whether it stopped.",
                "后台未确认是否已停止。",
            ),
        }
    }

    pub(crate) fn can_retry(self) -> bool {
        matches!(self, Self::Blocked | Self::Pending | Self::Unknown)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Quit {
    KeepOpen,
    DesktopOnly,
    StopHost,
}

pub(crate) fn complete_quit(
    mut choice: Quit,
    mut stop: impl FnMut() -> Option<StopResult>,
    mut recover: impl FnMut(StopResult) -> Quit,
    final_check: impl FnOnce() -> bool,
) -> bool {
    while choice == Quit::StopHost {
        let Some(result) = stop() else {
            return false;
        };
        if result == StopResult::Stopped {
            return final_check();
        }
        choice = recover(result);
        if choice == Quit::StopHost && !result.can_retry() {
            return false;
        }
    }
    choice == Quit::DesktopOnly && final_check()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unconfirmed_stop_keeps_views_without_running_the_final_close() {
        let outcomes = [
            (None, StopResult::Unknown),
            (Some(2), StopResult::Unknown),
            (Some(3), StopResult::Unknown),
            (Some(4), StopResult::Blocked),
            (Some(5), StopResult::Changed),
            (Some(6), StopResult::Pending),
            (Some(7), StopResult::Unconfirmed),
        ];
        assert_eq!(StopResult::from_code(Some(0)), StopResult::Stopped);
        for (code, result) in outcomes {
            assert_eq!(StopResult::from_code(code), result);
            assert!(!complete_quit(
                Quit::StopHost,
                || Some(result),
                |reported| {
                    assert_eq!(reported, result);
                    assert!(!reported.reason().0.is_empty());
                    Quit::KeepOpen
                },
                || panic!("the workbench must remain available"),
            ));
        }
        assert!(!StopResult::Changed.can_retry());
        assert!(!complete_quit(
            Quit::StopHost,
            || Some(StopResult::Changed),
            |_| Quit::StopHost,
            || panic!("a new generation must not be stopped by this window"),
        ));
    }

    #[test]
    fn retry_is_explicit_and_remains_subject_to_the_draft_guard() {
        let mut replies = [StopResult::Blocked, StopResult::Stopped].into_iter();
        assert!(!complete_quit(
            Quit::StopHost,
            || Some(replies.next().unwrap()),
            |result| {
                assert_eq!(result, StopResult::Blocked);
                assert!(result.can_retry());
                Quit::StopHost
            },
            || false,
        ));
        assert_eq!(replies.next(), None);
    }

    #[test]
    fn desktop_only_after_rejection_does_not_retry_shutdown() {
        let mut replies = [StopResult::Changed].into_iter();
        assert!(complete_quit(
            Quit::StopHost,
            || Some(replies.next().unwrap()),
            |result| {
                assert_eq!(result, StopResult::Changed);
                Quit::DesktopOnly
            },
            || true,
        ));
        assert!(complete_quit(
            Quit::DesktopOnly,
            || panic!("desktop-only quit must not contact the host"),
            |_| unreachable!(),
            || true,
        ));
    }

    #[test]
    fn pending_editor_write_does_not_close_or_send_another_stop() {
        assert!(!complete_quit(
            Quit::StopHost,
            || None,
            |_| panic!("an editor blocked the request before it reached the host"),
            || panic!("an editor is still saving"),
        ));
    }
}
