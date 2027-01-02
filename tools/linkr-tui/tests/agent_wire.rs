//! The assistant's half of the wire, end to end, against a local model.
//!
//! Unit tests cover the pieces — the request body, the SSE frames, the errors —
//! but only a real socket proves the pieces are wired to each other: the URL
//! the client composes, the headers it sends, the body it frames, and the
//! stream it reads back. The model lives on a port the kernel picks and speaks
//! hand-written SSE, so nothing here needs a network or a key.
//!
//! This is the test that caught a `delta` and its `usage` arriving in one SSE
//! event: the reader took the usage and dropped the text.

use std::io::{Read, Write};
use std::net::TcpListener;
use std::time::{Duration, Instant};

use linkr_tui::agent::config::AgentConfig;
use linkr_tui::app::App;

/// Serve one chat-completions request with the stream below, on a port the
/// kernel picks. Returns the port.
fn fake_model(stream: &'static str) -> (u16, std::thread::JoinHandle<Vec<u8>>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("a port");
    let port = listener.local_addr().expect("the address").port();
    let handle = std::thread::spawn(move || {
        let (mut socket, _) = listener.accept().expect("a connection");
        // Read the request head, then the body the head declares — the answer
        // only has to wait for the blank line, but the fake reads the body to
        // check what went out.
        let mut request = Vec::new();
        let mut byte = [0u8; 1];
        while !request.ends_with(b"\r\n\r\n") {
            match socket.read(&mut byte) {
                Ok(0) | Err(_) => break,
                Ok(_) => request.push(byte[0]),
            }
        }
        let head = String::from_utf8_lossy(&request).to_lowercase();
        let length = head
            .split("content-length:")
            .nth(1)
            .and_then(|rest| rest.split(['\r', '\n']).next())
            .and_then(|value| value.trim().parse::<usize>().ok())
            .unwrap_or(0);
        let mut body = vec![0u8; length];
        let mut got = 0;
        while got < length {
            match socket.read(&mut body[got..]) {
                Ok(0) | Err(_) => break,
                Ok(n) => got += n,
            }
        }
        request.extend_from_slice(&body[..got]);
        let response = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            stream.len(),
            stream
        );
        let _ = socket.write_all(response.as_bytes());
        let _ = socket.flush();
        // Hold the socket open until the client has drained it.
        std::thread::sleep(Duration::from_millis(100));
        request
    });
    (port, handle)
}

/// Serve one chat-completions request per stream, in order, and collect every
/// request body the model received.
fn fake_model_turns(
    streams: &[&'static str],
) -> (u16, std::thread::JoinHandle<Vec<Vec<u8>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("a port");
    let port = listener.local_addr().expect("the address").port();
    let streams: Vec<&'static str> = streams.to_vec();
    let handle = std::thread::spawn(move || {
        let mut bodies = Vec::new();
        for stream in streams {
            let Ok((mut socket, _)) = listener.accept() else {
                break;
            };
            let mut request = Vec::new();
            let mut byte = [0u8; 1];
            while !request.ends_with(b"\r\n\r\n") {
                match socket.read(&mut byte) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => request.push(byte[0]),
                }
            }
            let head = String::from_utf8_lossy(&request).to_lowercase();
            let length = head
                .split("content-length:")
                .nth(1)
                .and_then(|rest| rest.split(['\r', '\n']).next())
                .and_then(|value| value.trim().parse::<usize>().ok())
                .unwrap_or(0);
            let mut body = vec![0u8; length];
            let mut got = 0;
            while got < length {
                match socket.read(&mut body[got..]) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => got += n,
                }
            }
            bodies.push(body[..got].to_vec());
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                stream.len(),
                stream
            );
            let _ = socket.write_all(response.as_bytes());
            let _ = socket.flush();
            std::thread::sleep(Duration::from_millis(50));
        }
        bodies
    });
    (port, handle)
}

fn tool_call_stream(name: &str, arguments: &str) -> String {
    format!(
        "data: {{\"choices\":[{{\"delta\":{{\"tool_calls\":[{{\"index\":0,\"id\":\"call_1\",\"type\":\"function\",\"function\":{{\"name\":\"{name}\",\"arguments\":{}}}}}]}}}}]}}\r\n\r\n\
         data: {{\"choices\":[{{\"delta\":{{}},\"finish_reason\":\"tool_calls\"}}],\"usage\":{{\"prompt_tokens\":5,\"completion_tokens\":2}}}}\r\n\r\n\
         data: [DONE]\r\n\r\n",
        linkr_tui::agent::tasks::json_string(arguments),
    )
}

fn final_stream(text: &str) -> String {
    format!(
        "data: {{\"choices\":[{{\"delta\":{{\"content\":{}}},\"finish_reason\":\"stop\"}}],\"usage\":{{\"prompt_tokens\":7,\"completion_tokens\":3}}}}\r\n\r\ndata: [DONE]\r\n\r\n",
        linkr_tui::agent::tasks::json_string(text),
    )
}

fn pump_until_status(app: &mut App, wanted: &str) -> String {
    let deadline = Instant::now() + Duration::from_secs(15);
    while Instant::now() < deadline {
        app.pump();
        let status = app
            .assistant
            .tasks
            .first()
            .map(|task| task.status.clone())
            .unwrap_or_default();
        if status == wanted {
            return status;
        }
        if status == "answered" || status == "failed" {
            return status;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    app.assistant
        .tasks
        .first()
        .map(|task| task.status.clone())
        .unwrap_or_default()
}

fn key(app: &mut App, code: crossterm::event::KeyCode) {
    linkr_tui::views::assistant::handle_key(
        app,
        crossterm::event::KeyEvent::new(code, crossterm::event::KeyModifiers::NONE),
    );
}

struct LoopbackLink;

impl linkr_tui::transport::Link for LoopbackLink {
    fn open(
        self: Box<Self>,
    ) -> std::io::Result<(
        Box<dyn linkr_tui::transport::LinkReader>,
        Box<dyn linkr_tui::transport::LinkWriter>,
    )> {
        Box::new(linkr_tui::transport::stdio::StdioBridge::loopback()).open()
    }
    fn kind(&self) -> linkr_tui::transport::LinkKind {
        linkr_tui::transport::LinkKind::Stdio
    }
    fn describe(&self) -> String {
        "stdio: loopback".to_string()
    }
}

fn configured_app(port: u16) -> App {
    let mut app = App {
        lang: linkr_tui::i18n::Lang::Zh,
        ..App::default()
    };
    app.assistant.configured = true;
    app.assistant.config = Some(AgentConfig {
        endpoint: format!("http://127.0.0.1:{port}/v1"),
        model: "local-test".to_string(),
        api_key: String::new(),
        headers: Vec::new(),
        provider: "openai-completions",
        reasoning: "none",
        context_window: 8192,
        max_tokens: 512,
    });
    app
}

fn send_prompt(app: &mut App, prompt: &str) {
    app.assistant.chat_mut().composer = prompt.to_string();
    linkr_tui::views::assistant::handle_key(
        app,
        crossterm::event::KeyEvent::new(
            crossterm::event::KeyCode::Enter,
            crossterm::event::KeyModifiers::NONE,
        ),
    );
}

/// Pump until the task stops being in flight, or the deadline passes.
fn settle(app: &mut App) -> String {
    let deadline = Instant::now() + Duration::from_secs(15);
    while Instant::now() < deadline {
        app.pump();
        let status = app
            .assistant
            .tasks
            .first()
            .map(|task| task.status.clone())
            .unwrap_or_default();
        if status == "answered" || status == "failed" {
            return status;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    app.assistant
        .tasks
        .first()
        .map(|task| task.status.clone())
        .unwrap_or_default()
}

#[test]
fn a_prompt_is_answered_by_a_local_model() {
    let (port, server) = fake_model(
        "data: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}\r\n\r\n\
         data: {\"choices\":[{\"delta\":{\"content\":\" there\"}}],\"usage\":{\"prompt_tokens\":3,\"completion_tokens\":2}}\r\n\r\n\
         data: [DONE]\r\n\r\n",
    );
    let mut app = configured_app(port);
    send_prompt(&mut app, "say hello");

    assert_eq!(app.assistant.tasks.len(), 1, "the prompt was not taken");
    assert_eq!(app.assistant.tasks[0].status, "asking", "queued");

    let status = settle(&mut app);
    let task = &app.assistant.tasks[0];
    assert_eq!(status, "answered", "{}", task.summary);
    assert_eq!(task.summary, "hi there", "the stream was not assembled");
    assert_eq!(
        app.assistant.chat().usage,
        (3, 2),
        "the usage was not folded in"
    );
    let thread = app.assistant.chat().display.last().expect("a model turn");
    assert_eq!(thread.role, "assistant");
    assert_eq!(thread.text, "hi there");

    let request = server.join().expect("the server");
    let head = String::from_utf8_lossy(&request).to_string();
    assert!(
        head.starts_with("POST /v1/chat/completions HTTP/1.1"),
        "{head}"
    );
    assert!(head.contains("\"model\":\"local-test\""), "{head}");
}

#[test]
fn a_provider_that_refuses_says_so_in_the_interface_language() {
    let listener = TcpListener::bind("127.0.0.1:0").expect("a port");
    let port = listener.local_addr().expect("the address").port();
    let server = std::thread::spawn(move || {
        let (mut socket, _) = listener.accept().expect("a connection");
        let mut request = Vec::new();
        let mut byte = [0u8; 1];
        while !request.ends_with(b"\r\n\r\n") {
            match socket.read(&mut byte) {
                Ok(0) | Err(_) => break,
                Ok(_) => request.push(byte[0]),
            }
        }
        let body = "{\"error\":{\"message\":\"no such model\"}}";
        let response = format!(
            "HTTP/1.1 404 Not Found\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body.len(),
            body
        );
        let _ = socket.write_all(response.as_bytes());
        let _ = socket.flush();
        std::thread::sleep(Duration::from_millis(100));
    });

    let mut app = configured_app(port);
    send_prompt(&mut app, "say hello");
    let status = settle(&mut app);
    let task = &app.assistant.tasks[0];
    assert_eq!(status, "failed");
    assert!(
        task.summary.contains("服务商拒绝"),
        "the refusal is not in the interface's words: {}",
        task.summary
    );
    assert!(task.summary.contains("404"), "{}", task.summary);
    assert!(task.summary.contains("no such model"), "{}", task.summary);
    server.join().expect("the server");
}

#[test]
fn a_200_with_no_completion_is_a_failure_rather_than_an_empty_reply() {
    let (port, server) =
        fake_model("data: {\"choices\":[],\"usage\":{\"prompt_tokens\":1}}\r\n\r\n");
    let mut app = configured_app(port);
    send_prompt(&mut app, "say hello");
    let status = settle(&mut app);
    let task = &app.assistant.tasks[0];
    assert_eq!(status, "failed");
    assert!(task.summary.contains("没有回答"), "{}", task.summary);
    server.join().expect("the server");
}

#[test]
fn a_local_tool_runs_and_its_result_is_sent_back_to_the_model() {
    let first = tool_call_stream("read_serial_log", r#"{"limit":100}"#);
    let second = final_stream("the journal is empty");
    let first: &'static str = Box::leak(first.into_boxed_str());
    let second: &'static str = Box::leak(second.into_boxed_str());
    let (port, server) = fake_model_turns(&[first, second]);
    let mut app = configured_app(port);
    send_prompt(&mut app, "check the log");

    let status = settle(&mut app);
    assert_eq!(
        status, "answered",
        "{}",
        app.assistant.tasks.first().map(|t| &t.summary).cloned().unwrap_or_default()
    );
    assert!(
        app.assistant.tasks[0].summary.ends_with("the journal is empty"),
        "the final answer was not kept: {}",
        app.assistant.tasks[0].summary
    );
    assert!(
        app.assistant.tasks[0].summary.contains("[tool read_serial_log]"),
        "the tool trace was not kept: {}",
        app.assistant.tasks[0].summary
    );
    assert_eq!(app.assistant.chat().usage, (12, 5), "both model turns were billed once");

    let bodies = server.join().expect("the server");
    assert_eq!(bodies.len(), 2, "the model was not asked a second turn");
    let second_request = String::from_utf8_lossy(&bodies[1]);
    assert!(
        second_request.contains("\"role\":\"assistant\"")
            && second_request.contains("\"tool_calls\""),
        "the assistant tool-call turn was not sent back: {second_request}"
    );
    assert!(
        second_request.contains("\"role\":\"tool\"")
            && second_request.contains("\"tool_call_id\":\"call_1\""),
        "the tool result was not sent back: {second_request}"
    );
    assert!(
        second_request.contains("serial journal is empty"),
        "the tool result text was not in the request: {second_request}"
    );
}

#[test]
fn a_denied_tool_call_is_reported_and_not_retried() {
    let first = tool_call_stream("run_shell_command", r#"{"command":"rm -rf /tmp/linkr-denied-test"}"#);
    let second = final_stream("understood; nothing was sent");
    let first: &'static str = Box::leak(first.into_boxed_str());
    let second: &'static str = Box::leak(second.into_boxed_str());
    let (port, server) = fake_model_turns(&[first, second]);
    let mut app = configured_app(port);
    send_prompt(&mut app, "clean up");

    let awaiting = pump_until_status(&mut app, "awaiting");
    assert_eq!(awaiting, "awaiting", "the guarded command did not ask for approval");
    assert!(
        app.assistant.awaiting.as_deref().unwrap_or_default().contains("rm -rf"),
        "the approval bar did not name the command: {:?}",
        app.assistant.awaiting
    );
    key(&mut app, crossterm::event::KeyCode::Char('n'));

    let status = settle(&mut app);
    assert_eq!(status, "answered");
    assert!(app.assistant.awaiting.is_none());

    let bodies = server.join().expect("the server");
    assert_eq!(bodies.len(), 2);
    let second_request = String::from_utf8_lossy(&bodies[1]);
    assert!(
        second_request.contains("denied") && second_request.contains("nothing was sent"),
        "the denial was not given to the model: {second_request}"
    );
}

#[test]
fn an_approved_tool_call_runs_on_the_connected_target() {
    let first = tool_call_stream("run_shell_command", r#"{"command":"echo approved-ok"}"#);
    let second = final_stream("the command printed approved-ok");
    let first: &'static str = Box::leak(first.into_boxed_str());
    let second: &'static str = Box::leak(second.into_boxed_str());
    let (port, server) = fake_model_turns(&[first, second]);
    let mut app = configured_app(port);
    app.connect(Box::new(LoopbackLink)).expect("loopback opens");
    let deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < deadline && !app.connected() {
        app.pump();
        std::thread::sleep(Duration::from_millis(10));
    }
    assert!(app.connected(), "the loopback did not connect");

    send_prompt(&mut app, "run the echo");
    assert_eq!(pump_until_status(&mut app, "awaiting"), "awaiting");
    key(&mut app, crossterm::event::KeyCode::Char('y'));

    assert_eq!(settle(&mut app), "answered");
    let bodies = server.join().expect("the server");
    let second_request = String::from_utf8_lossy(&bodies[1]);
    assert!(
        second_request.contains("approved-ok") && second_request.contains("exit status 0"),
        "the real command result was not returned to the model: {second_request}"
    );
}

#[test]
fn malformed_tool_arguments_are_sent_as_an_empty_object() {
    let first = tool_call_stream("read_serial_log", "not json");
    let second = final_stream("done");
    let first: &'static str = Box::leak(first.into_boxed_str());
    let second: &'static str = Box::leak(second.into_boxed_str());
    let (port, server) = fake_model_turns(&[first, second]);
    let mut app = configured_app(port);
    send_prompt(&mut app, "go");
    assert_eq!(settle(&mut app), "answered");
    let bodies = server.join().expect("the server");
    let second_request = String::from_utf8_lossy(&bodies[1]);
    assert!(
        second_request.contains("\"arguments\":\"{}\""),
        "the invalid arguments were not normalized: {second_request}"
    );
}

#[test]
fn ask_user_pauses_and_the_answer_is_sent_back() {
    let first = tool_call_stream(
        "ask_user",
        r#"{"question":"Pick one","options":[{"label":"A"},{"label":"B","description":"second"}]}"#,
    );
    let second = final_stream("picked");
    let first: &'static str = Box::leak(first.into_boxed_str());
    let second: &'static str = Box::leak(second.into_boxed_str());
    let (port, server) = fake_model_turns(&[first, second]);
    let mut app = configured_app(port);
    send_prompt(&mut app, "ask me");
    assert_eq!(pump_until_status(&mut app, "awaiting"), "awaiting");
    assert!(app
        .agent_runs
        .iter()
        .any(|run| run.pending_question.is_some()));

    key(&mut app, crossterm::event::KeyCode::Down);
    key(&mut app, crossterm::event::KeyCode::Char(' '));
    key(&mut app, crossterm::event::KeyCode::Enter);

    assert_eq!(settle(&mut app), "answered");
    let bodies = server.join().expect("the server");
    let second_request = String::from_utf8_lossy(&bodies[1]);
    assert!(
        second_request.contains("answered") && second_request.contains("Pick one") && second_request.contains("B"),
        "the question answer was not sent back: {second_request}"
    );
}

#[test]
fn a_cancelled_question_is_not_guessed() {
    let first = tool_call_stream(
        "ask_user",
        r#"{"question":"Pick one","options":[{"label":"A"},{"label":"B"}]}"#,
    );
    let second = final_stream("cancelled");
    let first: &'static str = Box::leak(first.into_boxed_str());
    let second: &'static str = Box::leak(second.into_boxed_str());
    let (port, server) = fake_model_turns(&[first, second]);
    let mut app = configured_app(port);
    send_prompt(&mut app, "ask me");
    assert_eq!(pump_until_status(&mut app, "awaiting"), "awaiting");
    key(&mut app, crossterm::event::KeyCode::Esc);

    assert_eq!(settle(&mut app), "answered");
    let bodies = server.join().expect("the server");
    let second_request = String::from_utf8_lossy(&bodies[1]);
    assert!(
        second_request.contains("cancelled"),
        "cancellation was not reported: {second_request}"
    );
}

#[test]
fn load_tools_adds_the_group_to_the_next_request() {
    let first = tool_call_stream("load_tools", r#"{"groups":["web"]}"#);
    let second = final_stream("loaded");
    let first: &'static str = Box::leak(first.into_boxed_str());
    let second: &'static str = Box::leak(second.into_boxed_str());
    let (port, server) = fake_model_turns(&[first, second]);
    let mut app = configured_app(port);
    send_prompt(&mut app, "load web");
    assert_eq!(settle(&mut app), "answered");
    let bodies = server.join().expect("the server");
    let second_request = String::from_utf8_lossy(&bodies[1]);
    assert!(
        second_request.contains("read_web_page") && second_request.contains("search_radxa_docs"),
        "the loaded group was not offered on the next turn: {second_request}"
    );
}

#[test]
fn load_skill_returns_the_workflow_guidance() {
    let first = tool_call_stream("load_skill", r#"{"name":"boot-diagnosis"}"#);
    let second = final_stream("loaded");
    let first: &'static str = Box::leak(first.into_boxed_str());
    let second: &'static str = Box::leak(second.into_boxed_str());
    let (port, server) = fake_model_turns(&[first, second]);
    let mut app = configured_app(port);
    send_prompt(&mut app, "load boot skill");
    assert_eq!(settle(&mut app), "answered");
    let bodies = server.join().expect("the server");
    let second_request = String::from_utf8_lossy(&bodies[1]);
    assert!(
        second_request.contains("Boot diagnosis workflow"),
        "the skill body was not returned: {second_request}"
    );
}
