//! Optional tool groups (`mobile/src/agent-tool-groups.mjs`).
//!
//! The model sees the core loop first. Everything that touches a less common
//! surface — web pages, verification, downloads, accessory settings, files,
//! watching or a full profile probe — is loaded explicitly through
//! `load_tools`. Loading a group grants interfaces, never permission: the
//! approval and execution policy still gates every write.

/// The tools every task starts with.
pub const CORE: &[&str] = &[
    "ask_user",
    "load_tools",
    "load_skill",
    "get_task_checkpoint",
    "update_task_plan",
    "get_device_status",
    "read_serial_log",
    "search_serial_log",
    "probe_tools",
    "send_serial_input",
    "run_shell_command",
    "inspect_serial_execution",
    "monitor_serial_execution",
    "wait_for_serial_output",
];

#[derive(Debug, Clone, Copy)]
pub struct Group {
    pub name: &'static str,
    pub description: &'static str,
    pub tools: &'static [&'static str],
}

pub const GROUPS: &[Group] = &[
    Group {
        name: "web",
        description: "Read public documentation and find official Radxa pages.",
        tools: &["read_web_page", "search_radxa_docs"],
    },
    Group {
        name: "verification",
        description: "Compare target files or services with explicit expectations.",
        tools: &["verify_target_file", "verify_target_service"],
    },
    Group {
        name: "downloads",
        description: "Probe transfer tools and download to the target or this host. Stop after download.",
        tools: &["probe_download_tools", "download_to_target", "download_to_computer"],
    },
    Group {
        name: "accessory",
        description: "Read Bee diagnostics or change its UART, WiFi and WebDAV settings. Changes still need approval.",
        tools: &[
            "get_accessory_diagnostics",
            "set_uart_config",
            "wifi_scan",
            "set_wifi",
            "set_webdav",
        ],
    },
    Group {
        name: "notes",
        description: "Remember a confirmed, durable target fact with supporting evidence.",
        tools: &["remember_target_note"],
    },
    Group {
        name: "files",
        description: "Read bounded target file pages after probing dd and base64.",
        tools: &["read_target_file"],
    },
    Group {
        name: "watch",
        description: "Observe boot loops, crashes and explicit log patterns without sending input.",
        tools: &["watch_serial_output"],
    },
    Group {
        name: "profile",
        description: "Discover an unknown target's basic identity and capabilities; prefer focused probe_tools on known targets.",
        tools: &["probe_device_profile"],
    },
];

/// The catalog as the system prompt spells it.
pub fn prompt() -> String {
    let mut out = String::from("Optional tool groups (load_tools enables schemas, never permissions):\n");
    for group in GROUPS {
        out.push_str(&format!(
            "- {}: {} ({})\n",
            group.name,
            group.description,
            group.tools.join(", ")
        ));
    }
    out
}

/// The group that owns `tool`, when it is optional.
pub fn group_for_tool(tool: &str) -> Option<&'static Group> {
    GROUPS
        .iter()
        .find(|group| group.tools.contains(&tool))
}

/// The tools one group contributes.
pub fn tools_in(name: &str) -> Option<&'static [&'static str]> {
    GROUPS
        .iter()
        .find(|group| group.name == name)
        .map(|group| group.tools)
}

/// The group's own description, or `None` for an unknown name.
pub fn describe(name: &str) -> Option<&'static str> {
    GROUPS
        .iter()
        .find(|group| group.name == name)
        .map(|group| group.description)
}
