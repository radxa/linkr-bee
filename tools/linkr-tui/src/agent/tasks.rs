//! Task summaries (`web/agent_tasks.js`).
//!
//! Only task summaries persist: no model settings, live tool calls, permissions
//! or keys. Each task is keyed by a device identity so a board's history is
//! scoped to that board.

use super::config::Storage;
use super::redact::redact_task_text;
use super::report::ReportExecution;

pub const TASKS_KEY: &str = "linkr-agent-tasks-v1";
/// Reports reuse plans and target executions after a restart. They are kept
/// under their own key so the minimal flat task record stays readable.
pub const TASK_TRACES_KEY: &str = "linkr-agent-task-traces-v1";
const TRACE_EXECUTIONS_LIMIT: usize = 64;

/// How many tasks one device keeps: the newest this many, oldest dropped
/// first. Counted per device rather than across the shelf, because the shelf
/// is shared by every board the program has been pointed at.
pub const TASKS_PER_DEVICE: usize = 20;

/// The identity a task is stored under: the verified target id when bound,
/// otherwise the transport/device/uart triple.
pub fn device_identity(
    transport: &str,
    device_id: Option<&str>,
    uart: Option<&str>,
    target_id: Option<&str>,
    target_verified: bool,
) -> Option<String> {
    if target_verified {
        return target_id.map(|id| format!("target:{id}"));
    }
    device_id.map(|id| serde_json_like_array(&[transport, id, uart.unwrap_or("")]))
}

/// Emit the JSON array `[a, b, c]` the way the web client does, without a JSON
/// dependency: three plain strings joined with the escaping the upstream relies
/// on (`JSON.stringify`). Identifiers are device ids/transports, so quoting
/// only needs to handle embedded quotes.
fn serde_json_like_array(parts: &[&str]) -> String {
    let quoted: Vec<String> = parts.iter().map(|p| json_string(p)).collect();
    format!("[{}]", quoted.join(","))
}

/// Write a value as a JSON string literal, escaping what JSON requires.
///
/// Backslash and quote were the whole of this until the transport arrived, and
/// that was a latent bug rather than a harmless one: a control character — a
/// newline, a tab, a stray `\x01` from someone's serial log — was written
/// raw, which is invalid JSON. The store's reader would then fail to parse the
/// file and lose *every* task in it, not the one with the newline. A task
/// summary redacted for length is exactly the kind of text that can still carry
/// a control byte.
///
/// `\n`, `\r`, `\t` keep their short forms because every reader understands
/// those and a `\u000a` in a hand-edited file is noise. Everything else below
/// `0x20` becomes `\uXXXX`, which is the only portable spelling.
fn json_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            other if (other as u32) < 0x20 => {
                out.push_str(&format!("\\u{:04x}", other as u32));
            }
            other => out.push(other),
        }
    }
    out.push('"');
    out
}

/// Quote a string as a JSON string literal (shared by all stores).
pub fn json_string(s: &str) -> String {
    json_escape(s)
}

/// A task summary record.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskRecord {
    pub id: String,
    pub device_key: String,
    pub updated_at: u64,
    pub goal: String,
    pub summary: String,
    pub status: String,
}

/// A plan step within a task.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlanStep {
    pub title: String,
    pub status: String,
    pub verification: String,
    pub next_action: String,
}

/// A task store backed by `Storage`. All reads are defensive: corrupt or
/// non-array data yields an empty store.
pub struct TaskStore<S: Storage> {
    storage: S,
}

impl<S: Storage> TaskStore<S> {
    pub fn new(storage: S) -> Self {
        TaskStore { storage }
    }

    fn read(&self) -> Vec<RawTask> {
        match self.storage.get(TASKS_KEY) {
            Some(raw) => serde_json_like_parse_tasks(&raw).unwrap_or_default(),
            None => Vec::new(),
        }
    }

    pub fn list(&self, device_key: &str) -> Vec<TaskRecord> {
        self.read()
            .into_iter()
            .filter(|t| t.device_key == device_key)
            .rev()
            .map(|t| TaskRecord {
                id: t.id,
                device_key: t.device_key,
                updated_at: t.updated_at,
                goal: t.goal,
                summary: t.summary,
                status: match t.status.as_str() {
                    "running" | "asking" | "typing" | "awaiting" => {
                        "interrupted".to_string()
                    }
                    _ => t.status,
                },
            })
            .collect()
    }

    pub fn save(&mut self, task: &TaskRecord) {
        if task.device_key.is_empty() {
            return;
        }
        let item = RawTask {
            id: task.id.clone(),
            device_key: task.device_key.clone(),
            updated_at: task.updated_at,
            goal: redact_task_text(&task.goal),
            summary: redact_task_text(&task.summary),
            status: task.status.clone(),
        };
        let mut data = self.read();
        data.retain(|t| t.id != item.id);
        data.push(item);
        // The cap is per device. One shelf holds every board's history, so a
        // cap on the shelf would let the twentieth task on the board in hand
        // push the oldest task of a board that is not even connected off the
        // end — history the user never asked to lose.
        let mut seen: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
        let mut kept: Vec<RawTask> = Vec::new();
        for task in data.into_iter().rev() {
            let count = seen.entry(task.device_key.clone()).or_default();
            if *count < TASKS_PER_DEVICE {
                *count += 1;
                kept.push(task);
            }
        }
        kept.reverse();
        self.storage.set(TASKS_KEY, &serde_json_like_tasks(&kept));
    }

    /// Replace one device's stored tasks with exactly `tasks` (newest first).
    ///
    /// The view may keep a live older task when it trims past the cap, while
    /// `save` always evicts the oldest stored record. Rewriting the device's
    /// slice after a trim keeps the two views of history identical instead of
    /// letting a restart resurrect a task that was trimmed or lose one that
    /// the view still shows.
    pub fn replace_device_tasks(&mut self, device_key: &str, tasks: &[TaskRecord]) {
        let mut data = self.read();
        data.retain(|task| task.device_key != device_key);
        for task in tasks.iter().rev().take(TASKS_PER_DEVICE) {
            data.push(RawTask {
                id: task.id.clone(),
                device_key: device_key.to_string(),
                updated_at: task.updated_at,
                goal: redact_task_text(&task.goal),
                summary: redact_task_text(&task.summary),
                status: task.status.clone(),
            });
        }
        self.storage.set(TASKS_KEY, &serde_json_like_tasks(&data));
    }

    pub fn clear(&mut self, device_key: &str) {
        let data = self.read();
        let kept: Vec<RawTask> = data
            .into_iter()
            .filter(|t| t.device_key != device_key)
            .collect();
        self.storage.set(TASKS_KEY, &serde_json_like_tasks(&kept));
    }

    fn read_traces(&self) -> Vec<RawTrace> {
        self.storage
            .get(TASK_TRACES_KEY)
            .and_then(|raw| parse_traces(&raw))
            .unwrap_or_default()
    }

    /// Save one task's plan and execution report records. Both are bounded and
    /// redacted before hitting the file, like the task summary itself.
    pub fn save_trace(
        &mut self,
        device_key: &str,
        task_id: &str,
        plan: &[PlanStep],
        executions: &[ReportExecution],
    ) {
        if device_key.is_empty() || task_id.is_empty() {
            return;
        }
        let mut data = self.read_traces();
        data.retain(|trace| !(trace.device_key == device_key && trace.task_id == task_id));
        if !plan.is_empty() || !executions.is_empty() {
            let plan = plan.iter().take(8).cloned().collect::<Vec<_>>();
            let skip = executions.len().saturating_sub(TRACE_EXECUTIONS_LIMIT);
            let executions = executions.iter().skip(skip).cloned().collect::<Vec<_>>();
            data.push(RawTrace {
                device_key: device_key.to_string(),
                task_id: task_id.to_string(),
                plan,
                executions,
            });
        }
        let mut seen: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
        let mut kept: Vec<RawTrace> = Vec::new();
        for trace in data.into_iter().rev() {
            let count = seen.entry(trace.device_key.clone()).or_default();
            if *count < TASKS_PER_DEVICE {
                *count += 1;
                kept.push(trace);
            }
        }
        kept.reverse();
        if kept.is_empty() {
            self.storage.remove(TASK_TRACES_KEY);
        } else {
            self.storage
                .set(TASK_TRACES_KEY, &serde_json_like_traces(&kept));
        }
    }

    pub fn load_traces(&self, device_key: &str) -> Vec<(String, Vec<PlanStep>, Vec<ReportExecution>)> {
        self.read_traces()
            .into_iter()
            .filter(|trace| trace.device_key == device_key)
            .map(|trace| (trace.task_id, trace.plan, trace.executions))
            .collect()
    }

    pub fn clear_trace(&mut self, device_key: &str, task_id: &str) {
        let mut data = self.read_traces();
        let before = data.len();
        data.retain(|trace| !(trace.device_key == device_key && trace.task_id == task_id));
        if data.len() == before {
            return;
        }
        if data.is_empty() {
            self.storage.remove(TASK_TRACES_KEY);
        } else {
            self.storage
                .set(TASK_TRACES_KEY, &serde_json_like_traces(&data));
        }
    }
}

#[derive(Debug, Clone)]
struct RawTrace {
    device_key: String,
    task_id: String,
    plan: Vec<PlanStep>,
    executions: Vec<ReportExecution>,
}

fn serde_json_like_traces(traces: &[RawTrace]) -> String {
    let items: Vec<String> = traces
        .iter()
        .map(|trace| {
            let plan = trace
                .plan
                .iter()
                .map(|step| {
                    format!(
                        "{{\"title\":{},\"status\":{},\"verification\":{},\"nextAction\":{}}}",
                        json_string(&redact_task_text(&step.title)),
                        json_string(&redact_task_text(&step.status)),
                        json_string(&redact_task_text(&step.verification)),
                        json_string(&redact_task_text(&step.next_action)),
                    )
                })
                .collect::<Vec<_>>()
                .join(",");
            let executions = trace
                .executions
                .iter()
                .map(|record| {
                    let evidence: String = record.evidence.chars().take(2000).collect();
                    format!(
                        "{{\"id\":{},\"payload\":{},\"delivery\":{},\"executionStatus\":{},\"exitCode\":{},\"observation\":{},\"error\":{},\"downloadPath\":{},\"downloadBytes\":{},\"downloadSha256\":{},\"evidence\":{}}}",
                        json_string(&redact_task_text(&record.id)),
                        json_string(&redact_task_text(&record.payload)),
                        json_string(&redact_task_text(&record.delivery)),
                        json_string(&redact_task_text(&record.execution_status)),
                        json_string(&record.exit_code.map(|v| v.to_string()).unwrap_or_default()),
                        json_string(&redact_task_text(&record.observation)),
                        json_string(&redact_task_text(&record.error)),
                        json_string(&redact_task_text(&record.download_path)),
                        json_string(&record.download_bytes.map(|v| v.to_string()).unwrap_or_default()),
                        json_string(&redact_task_text(&record.download_sha256)),
                        json_string(&redact_task_text(&evidence)),
                    )
                })
                .collect::<Vec<_>>()
                .join(",");
            format!(
                "{{\"deviceKey\":{},\"taskId\":{},\"plan\":{},\"executions\":{}}}",
                json_string(&trace.device_key),
                json_string(&trace.task_id),
                json_string(&format!("[{plan}]")),
                json_string(&format!("[{executions}]")),
            )
        })
        .collect();
    format!("[{}]", items.join(","))
}

fn parse_traces(raw: &str) -> Option<Vec<RawTrace>> {
    let entries = parse_json_array(raw)?;
    Some(
        entries
            .into_iter()
            .map(|obj| {
                let device_key = obj.get("deviceKey").cloned().unwrap_or_default();
                let task_id = obj.get("taskId").cloned().unwrap_or_default();
                let mut plan = Vec::new();
                if let Some(raw_plan) = obj.get("plan") {
                    if let Some(steps) = parse_json_array(raw_plan) {
                        for step in steps.into_iter().take(8) {
                            plan.push(PlanStep {
                                title: step.get("title").cloned().unwrap_or_default(),
                                status: step
                                    .get("status")
                                    .cloned()
                                    .filter(|s| {
                                        matches!(
                                            s.as_str(),
                                            "pending" | "in_progress" | "completed" | "blocked"
                                        )
                                    })
                                    .unwrap_or_else(|| "pending".to_string()),
                                verification: step.get("verification").cloned().unwrap_or_default(),
                                next_action: step.get("nextAction").cloned().unwrap_or_default(),
                            });
                        }
                    }
                }
                let mut executions = Vec::new();
                if let Some(raw_executions) = obj.get("executions") {
                    if let Some(items) = parse_json_array(raw_executions) {
                        let skip = items.len().saturating_sub(TRACE_EXECUTIONS_LIMIT);
                        for item in items.into_iter().skip(skip) {
                            let field = |name: &str| {
                                item.get(name).cloned().unwrap_or_default()
                            };
                            let exit_code = field("exitCode").parse::<i64>().ok();
                            let download_bytes = field("downloadBytes").parse::<u64>().ok();
                            executions.push(ReportExecution {
                                id: field("id"),
                                payload: field("payload"),
                                delivery: field("delivery"),
                                execution_status: field("executionStatus"),
                                exit_code,
                                observation: field("observation"),
                                error: field("error"),
                                download_path: field("downloadPath"),
                                download_bytes,
                                download_sha256: field("downloadSha256"),
                                evidence: field("evidence"),
                            });
                        }
                    }
                }
                RawTrace {
                    device_key,
                    task_id,
                    plan,
                    executions,
                }
            })
            .filter(|trace| !trace.device_key.is_empty() && !trace.task_id.is_empty())
            .collect(),
    )
}

// A minimal, field-scoped JSON codec for the task store. Full JSON is out of
// scope for a zero-dependency crate, so we store exactly the fields the panel
// round-trips: id, deviceKey, updatedAt, goal, summary, status.

#[derive(Debug, Clone)]
struct RawTask {
    id: String,
    device_key: String,
    updated_at: u64,
    goal: String,
    summary: String,
    status: String,
}

fn serde_json_like_tasks(tasks: &[RawTask]) -> String {
    let items: Vec<String> = tasks
        .iter()
        .map(|t| {
            format!(
                "{{\"id\":{},\"deviceKey\":{},\"updatedAt\":{},\"goal\":{},\"summary\":{},\"status\":{}}}",
                json_string(&t.id),
                json_string(&t.device_key),
                t.updated_at,
                json_string(&t.goal),
                json_string(&t.summary),
                json_string(&t.status),
            )
        })
        .collect();
    format!("[{}]", items.join(","))
}

/// Parse the task array back out. Returns `None` on any malformation, which the
/// caller treats as an empty store (matching the upstream `try { } catch {}`).
fn serde_json_like_parse_tasks(raw: &str) -> Option<Vec<RawTask>> {
    parse_json_array(raw).map(|entries| {
        entries
            .into_iter()
            .filter_map(|obj| {
                let id = obj.get("id")?.clone();
                let device_key = obj.get("deviceKey")?.clone();
                let goal = obj.get("goal")?.clone();
                let summary = obj.get("summary")?.clone();
                let status = obj.get("status")?.clone();
                let updated_at = obj
                    .get("updatedAt")
                    .and_then(|v| v.parse().ok())
                    .unwrap_or(0);
                Some(RawTask {
                    id,
                    device_key,
                    updated_at,
                    goal,
                    summary,
                    status,
                })
            })
            .collect()
    })
}

/// A tiny JSON-object parser for flat `{"k":"v","k2":n}` records, shared by the
/// task and note stores.
pub fn parse_json_array(raw: &str) -> Option<Vec<std::collections::BTreeMap<String, String>>> {
    let raw = raw.trim();
    if !raw.starts_with('[') || !raw.ends_with(']') {
        return None;
    }
    let inner = &raw[1..raw.len() - 1];
    if inner.trim().is_empty() {
        return Some(Vec::new());
    }
    let mut out = Vec::new();
    for obj_str in split_top_level(inner, ',') {
        let obj = parse_json_object(obj_str)?;
        out.push(obj);
    }
    Some(out)
}

pub fn split_top_level(s: &str, sep: char) -> Vec<&str> {
    let mut parts = Vec::new();
    let mut depth: i32 = 0;
    let mut in_str = false;
    let mut escape = false;
    let mut start = 0;
    for (i, c) in s.char_indices() {
        if in_str {
            if escape {
                escape = false;
            } else if c == '\\' {
                escape = true;
            } else if c == '"' {
                in_str = false;
            }
            continue;
        }
        match c {
            '"' => in_str = true,
            '{' | '[' => depth += 1,
            // Saturating: a stray closer in a hand-written line must not read
            // as one level deeper, which is what a wrapped `0 - 1` amount to.
            '}' | ']' => depth = depth.saturating_sub(1),
            c if c == sep && depth == 0 => {
                parts.push(&s[start..i]);
                start = i + c.len_utf8();
            }
            _ => {}
        }
    }
    parts.push(&s[start..]);
    parts
}

pub(crate) fn parse_json_object(s: &str) -> Option<std::collections::BTreeMap<String, String>> {
    let s = s.trim();
    if !s.starts_with('{') || !s.ends_with('}') {
        return None;
    }
    let inner = &s[1..s.len() - 1];
    if inner.trim().is_empty() {
        return Some(Default::default());
    }
    let mut map = std::collections::BTreeMap::new();
    for pair in split_top_level(inner, ',') {
        let colon = find_top_level_colon(pair)?;
        let key = parse_json_string_literal(pair[..colon].trim())?;
        let value = parse_json_scalar(pair[colon + 1..].trim())?;
        map.insert(key, value);
    }
    Some(map)
}

pub fn find_top_level_colon(s: &str) -> Option<usize> {
    let mut in_str = false;
    let mut escape = false;
    for (i, c) in s.char_indices() {
        if in_str {
            if escape {
                escape = false;
            } else if c == '\\' {
                escape = true;
            } else if c == '"' {
                in_str = false;
            }
            continue;
        }
        match c {
            '"' => in_str = true,
            ':' => return Some(i),
            _ => {}
        }
    }
    None
}

fn parse_json_scalar(s: &str) -> Option<String> {
    if s.starts_with('"') {
        parse_json_string_literal(s)
    } else {
        // A number or literal; store its text.
        Some(s.to_string())
    }
}

pub fn parse_json_string_literal(s: &str) -> Option<String> {
    let s = s.trim();
    if !s.starts_with('"') || !s.ends_with('"') || s.len() < 2 {
        return None;
    }
    let body = &s[1..s.len() - 1];
    let mut out = String::new();
    let mut chars = body.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.next()? {
                '"' => out.push('"'),
                '\\' => out.push('\\'),
                'n' => out.push('\n'),
                'r' => out.push('\r'),
                't' => out.push('\t'),
                // The writer escapes every other control character as
                // `\uXXXX`. Without this arm the six characters came back as
                // text, and the next save escaped the backslash: a note grew
                // by one escape per round trip.
                'u' => match read_hex_escape(&mut chars) {
                    Some(ch) => out.push(ch),
                    // A malformed escape is left as the writer wrote it, which
                    // is this reader's habit for everything it cannot read.
                    None => out.push_str("\\u"),
                },
                other => {
                    out.push('\\');
                    out.push(other);
                }
            }
        } else {
            out.push(c);
        }
    }
    Some(out)
}

/// The four hex digits of a `\u` escape, and the low half of a surrogate pair
/// when the value is a high surrogate — `json_escape` writes one escape per
/// UTF-16 unit, so a character above the BMP arrives as two.
///
/// `None` for anything malformed, including a `\u` with no digits behind it.
fn read_hex_escape(chars: &mut std::str::Chars) -> Option<char> {
    let mut code = 0u32;
    for _ in 0..4 {
        code = code * 16 + chars.next()?.to_digit(16)?;
    }
    if (0xd800..0xdc00).contains(&code) {
        // A pair arrives as `\uXXXX\uYYYY` and is one character; a lone high
        // surrogate is not a character at all. The lookahead runs on a clone,
        // so a `\` that turns out to be content is still there for the next
        // round of the caller's loop.
        let mut probe = chars.clone();
        if probe.next() != Some('\\') || probe.next() != Some('u') {
            return Some('\u{fffd}');
        }
        let mut low = 0u32;
        for _ in 0..4 {
            low = low * 16 + probe.next()?.to_digit(16)?;
        }
        if !(0xdc00..0xe000).contains(&low) {
            return Some('\u{fffd}');
        }
        *chars = probe;
        return char::from_u32(0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00));
    }
    Some(char::from_u32(code).unwrap_or('\u{fffd}'))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Default)]
    struct MemStorage(std::collections::HashMap<String, String>);

    impl Storage for MemStorage {
        fn get(&self, key: &str) -> Option<String> {
            self.0.get(key).cloned()
        }
        fn set(&mut self, key: &str, value: &str) {
            self.0.insert(key.to_string(), value.to_string());
        }
        fn remove(&mut self, key: &str) {
            self.0.remove(key);
        }
    }

    #[test]
    fn device_identity_prefers_the_verified_target() {
        assert_eq!(
            device_identity("ble", Some("AA:BB"), Some("uart"), Some("t-1"), true),
            Some("target:t-1".to_string())
        );
        assert_eq!(
            device_identity("ble", Some("AA:BB"), Some("uart"), None, false),
            Some("[\"ble\",\"AA:BB\",\"uart\"]".to_string())
        );
        assert_eq!(device_identity("ble", None, None, None, false), None);
    }

    #[test]
    fn tasks_round_trip_and_are_redacted() {
        let mut store = TaskStore::new(MemStorage::default());
        store.save(&TaskRecord {
            id: "t1".to_string(),
            device_key: "target:t-1".to_string(),
            updated_at: 100,
            goal: "password: hunter2".to_string(),
            summary: "Bearer abc".to_string(),
            status: "done".to_string(),
        });
        let list = store.list("target:t-1");
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].goal, "password: [redacted]");
        assert_eq!(list[0].summary, "Bearer [redacted]");
    }

    #[test]
    fn running_tasks_are_reported_interrupted() {
        let mut store = TaskStore::new(MemStorage::default());
        store.save(&TaskRecord {
            id: "t1".to_string(),
            device_key: "k".to_string(),
            updated_at: 0,
            goal: "g".to_string(),
            summary: "s".to_string(),
            status: "running".to_string(),
        });
        assert_eq!(store.list("k")[0].status, "interrupted");
    }

    /// The cap counts each board's tasks, not the shelf's: filling one board's
    /// history must not push another board's tasks off the end.
    #[test]
    fn the_cap_is_per_device() {
        let mut store = TaskStore::new(MemStorage::default());
        for i in 0..(TASKS_PER_DEVICE + 5) {
            store.save(&TaskRecord {
                id: format!("a{i}"),
                device_key: "board-a".to_string(),
                updated_at: i as u64,
                goal: format!("goal {i}"),
                summary: String::new(),
                status: "done".to_string(),
            });
        }
        store.save(&TaskRecord {
            id: "b1".to_string(),
            device_key: "board-b".to_string(),
            updated_at: 1,
            goal: "the other board's only task".to_string(),
            summary: String::new(),
            status: "done".to_string(),
        });
        let a = store.list("board-a");
        let b = store.list("board-b");
        assert_eq!(a.len(), TASKS_PER_DEVICE, "board a keeps its own cap");
        assert_eq!(
            a[0].id,
            format!("a{}", TASKS_PER_DEVICE + 4),
            "the newest of board a is first"
        );
        assert_eq!(
            a.last().map(|t| t.id.as_str()),
            Some("a5"),
            "oldest dropped"
        );
        assert_eq!(
            b.len(),
            1,
            "board b's task survived board a being filled: {b:?}"
        );
    }

    #[test]
    fn clear_scopes_to_a_device() {
        let mut store = TaskStore::new(MemStorage::default());
        for (id, key) in [("t1", "a"), ("t2", "b")] {
            store.save(&TaskRecord {
                id: id.to_string(),
                device_key: key.to_string(),
                updated_at: 0,
                goal: "g".to_string(),
                summary: "s".to_string(),
                status: "done".to_string(),
            });
        }
        store.clear("a");
        assert!(store.list("a").is_empty());
        assert_eq!(store.list("b").len(), 1);
    }

    #[test]
    fn replacing_device_tasks_keeps_exactly_the_views_history() {
        let mut store = TaskStore::new(MemStorage::default());
        for i in 0..TASKS_PER_DEVICE {
            store.save(&TaskRecord {
                id: format!("t{i}"),
                device_key: "a".to_string(),
                updated_at: i as u64,
                goal: format!("g{i}"),
                summary: "s".to_string(),
                status: "done".to_string(),
            });
        }
        // Another device's records must survive the replacement.
        store.save(&TaskRecord {
            id: "b1".to_string(),
            device_key: "b".to_string(),
            updated_at: 0,
            goal: "g".to_string(),
            summary: "s".to_string(),
            status: "done".to_string(),
        });
        // Simulate the view keeping live t0 while evicting t1 in the middle.
        let mut kept: Vec<TaskRecord> = (2..TASKS_PER_DEVICE)
            .rev()
            .map(|i| TaskRecord {
                id: format!("t{i}"),
                device_key: "a".to_string(),
                updated_at: i as u64,
                goal: format!("g{i}"),
                summary: "s".to_string(),
                status: "done".to_string(),
            })
            .collect();
        kept.push(TaskRecord {
            id: "t0".to_string(),
            device_key: "a".to_string(),
            updated_at: 0,
            goal: "g0".to_string(),
            summary: "s".to_string(),
            status: "asking".to_string(),
        });
        store.replace_device_tasks("a", &kept);
        let a = store.list("a");
        assert_eq!(a.len(), TASKS_PER_DEVICE - 1);
        assert_eq!(a[0].id, "t19");
        assert_eq!(a.last().unwrap().id, "t0");
        assert!(!a.iter().any(|task| task.id == "t1"));
        assert_eq!(store.list("b").len(), 1);
    }

    fn step(title: &str) -> PlanStep {
        PlanStep {
            title: title.to_string(),
            status: "completed".to_string(),
            verification: "checked".to_string(),
            next_action: String::new(),
        }
    }

    fn execution(index: usize, payload: &str) -> ReportExecution {
        ReportExecution {
            id: format!("e{index}"),
            payload: payload.to_string(),
            delivery: "sent".to_string(),
            execution_status: "completed".to_string(),
            exit_code: Some(0),
            observation: "ok".to_string(),
            error: String::new(),
            download_path: String::new(),
            download_bytes: Some(1),
            download_sha256: String::new(),
            evidence: format!("evidence {index}"),
        }
    }

    #[test]
    fn traces_round_trip_redact_and_bound_plan_and_executions() {
        let mut store = TaskStore::new(MemStorage::default());
        let plan: Vec<PlanStep> = (0..10).map(|i| step(&format!("step {i}"))).collect();
        let mut executions: Vec<ReportExecution> = (0..70)
            .map(|i| execution(i, &format!("cmd {i}")))
            .collect();
        executions[69].payload = "password: hunter2".to_string();
        executions[69].evidence = "Bearer secret-token".to_string();
        store.save_trace("board-a", "t1", &plan, &executions);

        let rendered = store.storage.0.get(TASK_TRACES_KEY).expect("a trace");
        assert!(!rendered.contains("hunter2"), "{rendered}");
        assert!(!rendered.contains("secret-token"), "{rendered}");

        let loaded = store.load_traces("board-a");
        assert_eq!(loaded.len(), 1);
        let (task_id, plan, executions) = &loaded[0];
        assert_eq!(task_id, "t1");
        assert_eq!(plan.len(), 8, "plans are capped at eight steps");
        assert_eq!(plan[0].title, "step 0");
        assert_eq!(executions.len(), 64, "executions are capped at 64");
        assert_eq!(executions[0].id, "e6");
        assert_eq!(executions.last().unwrap().id, "e69");
        assert_eq!(executions.last().unwrap().exit_code, Some(0));
        assert_eq!(executions.last().unwrap().download_bytes, Some(1));

        // Saving an empty trace removes the entry and its key.
        store.save_trace("board-a", "t1", &[], &[]);
        assert!(store.load_traces("board-a").is_empty());
        assert!(!store.storage.0.contains_key(TASK_TRACES_KEY));
    }

    #[test]
    fn traces_are_scoped_cleared_and_capped_per_device() {
        let mut store = TaskStore::new(MemStorage::default());
        for i in 0..(TASKS_PER_DEVICE + 3) {
            store.save_trace("a", &format!("t{i}"), &[step(&format!("p{i}"))], &[]);
        }
        store.save_trace("b", "b1", &[step("other")], &[]);
        let a = store.load_traces("a");
        assert_eq!(a.len(), TASKS_PER_DEVICE);
        assert_eq!(a[0].0, "t3");
        assert_eq!(a.last().map(|t| t.0.as_str()), Some("t22"));
        let b = store.load_traces("b");
        assert_eq!(b.len(), 1);
        assert_eq!(b[0].0, "b1");

        store.clear_trace("a", "t10");
        assert_eq!(store.load_traces("a").len(), TASKS_PER_DEVICE - 1);
        assert!(!store.load_traces("a").iter().any(|t| t.0 == "t10"));
        assert_eq!(store.load_traces("b").len(), 1, "other device untouched");

        store.clear_trace("a", "missing");
        assert_eq!(store.load_traces("a").len(), TASKS_PER_DEVICE - 1);
        for i in 0..TASKS_PER_DEVICE {
            store.clear_trace("a", &format!("t{}", i + 3));
        }
        assert!(store.load_traces("a").is_empty());
        assert_eq!(store.load_traces("b").len(), 1);
    }

    /// The writer spells a control character `\uXXXX`; the reader has to read
    /// that spelling back. Read as six characters of text instead, the escape
    /// was escaped again on the next save and the text grew by one escape for
    /// every round trip through the store.
    #[test]
    fn a_control_character_survives_its_escaped_spelling() {
        let original = "line\u{1b}[31mred\u{7}bell\u{1f}\r\nnext";
        let quoted = json_escape(original);
        let read_back = parse_json_string_literal(&quoted).expect("the writer's own quoting");
        assert_eq!(read_back, original);
        // Twice, because the growth only showed on the second pass.
        let again = parse_json_string_literal(&json_escape(&read_back)).expect("again");
        assert_eq!(again, original, "the text must not grow a round trip");
    }

    /// A character above the BMP is two escapes and one character, and a lone
    /// surrogate is the replacement character rather than a panic.
    #[test]
    fn a_surrogate_pair_reads_as_one_character() {
        assert_eq!(
            parse_json_string_literal("\"\\ud83d\\ude00\"").expect("a pair"),
            "😀"
        );
        assert_eq!(
            parse_json_string_literal("\"\\ud83dx\"").expect("a lone high half"),
            "\u{fffd}x"
        );
        assert_eq!(
            parse_json_string_literal("\"\\udc00\"").expect("a lone low half"),
            "\u{fffd}"
        );
        assert_eq!(
            parse_json_string_literal("\"\\u0041\"").expect("plain ASCII"),
            "A"
        );
    }
}
