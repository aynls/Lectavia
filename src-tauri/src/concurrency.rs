use std::{fs, path::Path, sync::LazyLock};

use tokio::sync::{Mutex, watch};

pub const MAX: u64 = 9_007_199_254_740_991;
pub const FILE: &str = "task-concurrency.json";

pub fn load(path: &Path) -> Option<u64> {
    fs::read_to_string(path)
        .ok()
        .and_then(|value| serde_json::from_str::<u64>(&value).ok())
        .filter(|limit| (1..=MAX).contains(limit))
}

#[derive(Default)]
struct State {
    limit: Option<u64>,
    active: u64,
}

static REQUESTS: LazyLock<watch::Sender<State>> =
    LazyLock::new(|| watch::Sender::new(State::default()));
static WAITERS: Mutex<()> = Mutex::const_new(());

pub fn set_limit(limit: Option<u64>) {
    REQUESTS.send_modify(|state| state.limit = limit);
}

pub struct Permit;

pub async fn acquire() -> Permit {
    // Only the first waiter listens for releases and live limit changes.
    let _turn = WAITERS.lock().await;
    let mut changes = REQUESTS.subscribe();
    loop {
        if REQUESTS.send_if_modified(|state| {
            if state.limit.is_some_and(|limit| state.active >= limit) {
                return false;
            }
            state.active += 1;
            true
        }) {
            return Permit;
        }
        changes.changed().await.expect("static request limiter");
    }
}

impl Drop for Permit {
    fn drop(&mut self) {
        REQUESTS.send_modify(|state| state.active -= 1);
    }
}
