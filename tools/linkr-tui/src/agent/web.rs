//! Read-only HTTP helpers for the assistant's web tools.
//!
//! These are deliberately bounded: a page is fetched without cookies or model
//! credentials, the body size is capped, and the result is text and links. A
//! download is the one writing operation and its caller gives the path.

use std::time::Duration;

use futures::StreamExt;
use reqwest::Client;

const PAGE_BODY_LIMIT: usize = 512 * 1024;
const DOC_INDEX: &str = "https://docs.radxa.com/llms.txt";
const TREE_API: &str = "https://api.github.com/repos/radxa-docs/docs/git/trees/main?recursive=1";
const RAW_ROOT: &str = "https://raw.githubusercontent.com/radxa-docs/docs/main/";

/// One readable page, already stripped of markup and bounded.
#[derive(Debug, Clone)]
pub struct Page {
    pub url: String,
    pub title: String,
    pub text: String,
    pub links: Vec<(String, String)>,
    pub offset: usize,
    pub total: usize,
    pub has_more: bool,
}

/// Fetch and read one public page.
pub fn read_page(
    url: &str,
    offset: usize,
    limit: usize,
    find: Option<&str>,
) -> Result<Page, String> {
    let url = url.trim();
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err("read_web_page needs a public http:// or https:// URL".to_string());
    }
    if url
        .split_once("://")
        .and_then(|(_, rest)| rest.split('/').next())
        .is_some_and(|authority| authority.contains('@'))
    {
        return Err("read_web_page does not accept credentials in the URL".to_string());
    }
    let response = fetch(url, PAGE_BODY_LIMIT)?;
    let body = response.1;
    let title = html_title(&body);
    let links = extract_links(url, &body);
    let mut text = if body.contains('<') {
        strip_html(&body)
    } else {
        body
    };
    compact(&mut text);
    let total = text.chars().count();
    let mut start = offset.min(total);
    if let Some(needle) = find.map(str::trim).filter(|v| !v.is_empty()) {
        if let Some((at, _)) = find_case_insensitive(&text, needle) {
            start = at.saturating_sub(400);
        } else {
            return Ok(Page {
                url: url.to_string(),
                title,
                text: format!("{needle:?} was not found in this page."),
                links,
                offset,
                total,
                has_more: false,
            });
        }
    }
    let limit = limit.clamp(1, 16_000);
    let page_text: String = text.chars().skip(start).take(limit).collect();
    Ok(Page {
        url: url.to_string(),
        title,
        text: page_text,
        links,
        offset: start,
        total,
        has_more: start + limit < total,
    })
}

/// Search the official Radxa navigation index, or the documentation source
/// tree when `repository` is selected.
pub fn search_docs(
    query: &str,
    board: Option<&str>,
    language: Option<&str>,
    source: &str,
    limit: usize,
) -> Result<String, String> {
    let query = query.trim();
    if query.is_empty() {
        return Err("search_radxa_docs needs a query".to_string());
    }
    let board = board.unwrap_or("").trim().to_lowercase();
    let limit = limit.clamp(1, 12);
    let repository = source == "repository";
    let body = fetch(if repository { TREE_API } else { DOC_INDEX }, PAGE_BODY_LIMIT)?.1;
    Ok(search_docs_in(query, &board, language, repository, limit, &body))
}

fn search_docs_in(
    query: &str,
    board: &str,
    language: Option<&str>,
    repository: bool,
    limit: usize,
    body: &str,
) -> String {
    let needle = query.trim().to_lowercase();
    let mut hits = Vec::new();
    let mut matched_boards = Vec::new();
    if repository {
        let mut paths: Vec<String> = extract_json_strings(body, "path")
            .into_iter()
            .filter(|path| {
                let lower = path.to_lowercase();
                (lower.ends_with(".md") || lower.ends_with(".mdx"))
                    && lower.contains(&needle)
                    && (board.is_empty() || lower.contains(&board))
            })
            .collect();
        paths.sort();
        paths.dedup();
        for path in paths.into_iter().take(limit) {
            hits.push(format!("- {}\n  {}", path, format!("{RAW_ROOT}{path}")));
        }
    } else {
        for line in body.lines() {
            let lower = line.to_lowercase();
            if !lower.contains(&needle) || (!board.is_empty() && !lower.contains(board)) {
                continue;
            }
            if let Some((title, url)) = markdown_link(line) {
                if board.is_empty()
                    || title.to_lowercase().contains(board)
                    || url.to_lowercase().contains(board)
                {
                    let name = title.to_string();
                    if !matched_boards.iter().any(|b| b == &name) {
                        matched_boards.push(name);
                    }
                }
                hits.push(format!("- {title}\n  {url}"));
                if hits.len() >= limit {
                    break;
                }
            }
        }
    }
    let scope = if repository {
        "repository Markdown/MDX paths"
    } else {
        "official docs navigation"
    };
    let mut out = format!(
        "Radxa documentation search\nquery: {query}\nboard: {}\nlanguage: {}\nsource: {scope}\nmatched: {}\n",
        if board.is_empty() { "(any)" } else { board },
        language.unwrap_or("any"),
        if matched_boards.is_empty() {
            "(no board names matched)".to_string()
        } else {
            matched_boards.join(", ")
        }
    );
    if hits.is_empty() {
        out.push_str(
            "No result in this index. That does not prove no documentation exists; try a broader topic or source=repository.\n",
        );
    } else {
        out.push_str(&hits.join("\n"));
        out.push_str("\nRead the returned URLs with read_web_page. Search results are navigation, not evidence of hardware support.\n");
    }
    out
}

/// Download one URL to `path`, capped at `max_bytes`. The destination is
/// created exclusively so an existing file is never overwritten, and any
/// failure or digest mismatch removes the partial file. Returns the byte count,
/// the SHA-256 and whether an expected digest matched.
pub fn download_to(
    url: &str,
    path: &std::path::Path,
    expected_sha256: Option<&str>,
    max_bytes: usize,
) -> Result<(usize, String, Option<bool>), String> {
    let client = Client::builder()
        .timeout(Duration::from_secs(300))
        .redirect(reqwest::redirect::Policy::limited(5))
        .build()
        .map_err(|e| format!("HTTP client failed: {e}"))?;
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|e| format!("network runtime failed: {e}"))?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("cannot create directory: {e}"))?;
    }
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|e| format!("cannot save download: {e}"))?;
    let outcome: Result<(usize, Vec<u8>), String> = runtime.block_on(async {
        let response = client
            .get(url)
            .header("user-agent", "linkr-bee-agent/1")
            .send()
            .await
            .map_err(|e| format!("request failed: {e}"))?;
        let status = response.status();
        if !status.is_success() {
            let body = response.text().await.unwrap_or_default();
            let body: String = body.chars().take(400).collect();
            return Err(format!("HTTP {status}: {body}"));
        }
        if response
            .content_length()
            .is_some_and(|length| length > max_bytes as u64)
        {
            return Err(format!(
                "the response is larger than the {} byte limit",
                max_bytes
            ));
        }
        let mut stream = response.bytes_stream();
        let mut bytes = Vec::new();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|e| format!("read failed: {e}"))?;
            if bytes.len().saturating_add(chunk.len()) > max_bytes {
                return Err(format!(
                    "the response is larger than the {} byte limit",
                    max_bytes
                ));
            }
            bytes.extend_from_slice(&chunk);
        }
        Ok((bytes.len(), bytes))
    });
    let (len, bytes) = match outcome {
        Ok(value) => value,
        Err(why) => {
            drop(file);
            let _ = std::fs::remove_file(path);
            return Err(why);
        }
    };
    use std::io::Write;
    if let Err(e) = file.write_all(&bytes).and_then(|_| file.flush()) {
        drop(file);
        let _ = std::fs::remove_file(path);
        return Err(format!("cannot save download: {e}"));
    }
    drop(file);
    let digest = crate::sha256::hex_digest(&bytes);
    let matched = expected_sha256.map(|expected| {
        expected.trim().eq_ignore_ascii_case(&digest)
    });
    if matched == Some(false) {
        let _ = std::fs::remove_file(path);
        return Err(format!(
            "SHA-256 mismatch: expected {}, got {}; the file was not saved",
            expected_sha256.unwrap_or_default().trim(),
            digest
        ));
    }
    Ok((len, digest, matched))
}

fn fetch(url: &str, max_bytes: usize) -> Result<(String, String), String> {
    let (mime, bytes) = fetch_bytes(url, max_bytes, true)?;
    Ok((mime, String::from_utf8_lossy(&bytes).into_owned()))
}

fn fetch_bytes(
    url: &str,
    max_bytes: usize,
    text_only: bool,
) -> Result<(String, Vec<u8>), String> {
    let client = Client::builder()
        .timeout(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::limited(5))
        .build()
        .map_err(|e| format!("HTTP client failed: {e}"))?;
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|e| format!("network runtime failed: {e}"))?;
    runtime.block_on(async move {
        let response = client
            .get(url)
            .header("user-agent", "linkr-bee-agent/1")
            .header("accept", "text/html, text/plain, application/json, */*;q=0.5")
            .send()
            .await
            .map_err(|e| format!("request failed: {e}"))?;
        let status = response.status();
        if !status.is_success() {
            let body = response.text().await.unwrap_or_default();
            let body: String = body.chars().take(400).collect();
            return Err(format!("HTTP {status}: {body}"));
        }
        let content_type = response
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_string();
        if text_only
            && (content_type.starts_with("image/")
                || content_type.starts_with("audio/")
                || content_type.starts_with("video/")
                || content_type.starts_with("application/octet-stream"))
        {
            return Err(format!(
                "this URL is binary ({content_type}); read_web_page does not save binary files"
            ));
        }
        if response
            .content_length()
            .is_some_and(|length| length > max_bytes as u64)
        {
            return Err(format!(
                "the response is larger than the {} byte limit",
                max_bytes
            ));
        }
        let mut stream = response.bytes_stream();
        let mut bytes = Vec::new();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|e| format!("read failed: {e}"))?;
            if bytes.len().saturating_add(chunk.len()) > max_bytes {
                return Err(format!(
                    "the response is larger than the {} byte limit",
                    max_bytes
                ));
            }
            bytes.extend_from_slice(&chunk);
        }
        Ok((content_type, bytes))
    })
}

/// Find `needle` in `text` ignoring case, returning `(start_char, end_char)`
/// indexes into the original text. The comparison uses lowercase expansion
/// with an explicit map back, so characters whose lowercase is longer than the
/// original never make an offset slice a character in half.
fn find_case_insensitive(text: &str, needle: &str) -> Option<(usize, usize)> {
    let needle_lower: Vec<char> = needle.to_lowercase().chars().collect();
    if needle_lower.is_empty() {
        return None;
    }
    let mut lower: Vec<char> = Vec::new();
    let mut map: Vec<usize> = Vec::new();
    for (index, ch) in text.chars().enumerate() {
        for folded in ch.to_lowercase() {
            lower.push(folded);
            map.push(index);
        }
    }
    if needle_lower.len() > lower.len() {
        return None;
    }
    for start in 0..=lower.len() - needle_lower.len() {
        if lower[start..start + needle_lower.len()] == needle_lower[..] {
            let orig_start = map[start];
            let orig_end = map[start + needle_lower.len() - 1] + 1;
            return Some((orig_start, orig_end));
        }
    }
    None
}

fn markdown_link(line: &str) -> Option<(&str, &str)> {
    let open = line.find('[')?;
    let close = line[open..].find(']')? + open;
    let after = &line[close + 1..];
    let after = after.strip_prefix('(')?;
    let end = after.find(')')?;
    Some((&line[open + 1..close], after[..end].trim()))
}

fn html_title(html: &str) -> String {
    let lower = html.to_lowercase();
    let start = lower.find("<title").and_then(|i| html[i..].find('>').map(|j| i + j + 1));
    let Some(start) = start else {
        return String::new();
    };
    let end = lower[start..].find("</title>").map(|i| start + i);
    let Some(end) = end else {
        return String::new();
    };
    decode_entities(&strip_tags(&html[start..end]))
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn extract_links(base: &str, html: &str) -> Vec<(String, String)> {
    let lower = html.to_lowercase();
    let mut out = Vec::new();
    let mut at = 0usize;
    while let Some(found) = lower[at..].find("<a ") {
        let start = at + found;
        let Some(tag_end) = lower[start..].find('>').map(|i| start + i) else {
            break;
        };
        let tag = &html[start..=tag_end];
        if let Some(href) = attribute(tag, "href") {
            let href = decode_entities(href.trim());
            if href.starts_with("http://") || href.starts_with("https://") || href.starts_with('/') {
                let url = resolve(base, &href);
                let Some(close) = lower[tag_end..].find("</a>").map(|i| tag_end + i) else {
                    at = tag_end + 1;
                    continue;
                };
                let text = decode_entities(&strip_tags(&html[tag_end + 1..close]))
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ");
                if !url.is_empty() && !out.iter().any(|(u, _)| u == &url) {
                    out.push((url, text));
                }
                if out.len() >= 20 {
                    break;
                }
                at = close + 4;
                continue;
            }
        }
        at = tag_end + 1;
    }
    out
}

fn resolve(base: &str, href: &str) -> String {
    if href.starts_with("http://") || href.starts_with("https://") {
        return href.to_string();
    }
    let origin_end = base
        .find("://")
        .and_then(|i| base[i + 3..].find('/').map(|j| i + 3 + j))
        .unwrap_or(base.len());
    let origin = &base[..origin_end];
    if href.starts_with('/') {
        format!("{origin}{href}")
    } else {
        let path = base[..base.find(['?', '#']).unwrap_or(base.len())].trim_end_matches('/');
        let dir = path.rsplit_once('/').map(|(d, _)| d).unwrap_or(path);
        format!("{dir}/{href}")
    }
}

fn attribute<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let lower = tag.to_lowercase();
    let at = lower.find(&format!("{name}="))? + name.len() + 1;
    let rest = &tag[at..];
    let quote = rest.chars().next()?;
    if quote == '"' || quote == '\'' {
        let end = rest[1..].find(quote)? + 1;
        Some(&rest[1..end])
    } else {
        Some(rest.split([' ', '>']).next().unwrap_or(""))
    }
}

fn strip_html(html: &str) -> String {
    let mut out = String::with_capacity(html.len() / 2);
    let lower = html.to_lowercase();
    let mut at = 0usize;
    while at < html.len() {
        if let Some(found) = lower[at..].find('<') {
            out.push_str(&html[at..at + found]);
            let start = at + found;
            if lower[start..].starts_with("<script") || lower[start..].starts_with("<style") {
                let close = if lower[start..].starts_with("<script") {
                    "</script>"
                } else {
                    "</style>"
                };
                if let Some(end) = lower[start..].find(close) {
                    at = start + end + close.len();
                    continue;
                }
            }
            let Some(end) = lower[start..].find('>').map(|i| start + i) else {
                break;
            };
            if matches!(
                tag_name(&lower[start..=end]),
                "p" | "br" | "div" | "li" | "tr" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "pre" | "section"
            ) {
                out.push('\n');
            } else {
                out.push(' ');
            }
            at = end + 1;
        } else {
            out.push_str(&html[at..]);
            break;
        }
    }
    decode_entities(&out)
}

fn tag_name(tag: &str) -> &str {
    let tag = tag.trim_start_matches('<').trim_start_matches('/');
    tag.split([' ', '>', '/', '\t', '\n']).next().unwrap_or("")
}

fn strip_tags(html: &str) -> String {
    let mut out = String::new();
    let mut in_tag = false;
    for ch in html.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out
}

fn decode_entities(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut at = 0usize;
    while let Some(found) = text[at..].find('&') {
        out.push_str(&text[at..at + found]);
        let start = at + found;
        let Some(end) = text[start..].find(';').map(|i| start + i) else {
            out.push('&');
            at = start + 1;
            continue;
        };
        let entity = &text[start + 1..end];
        let replacement = match entity {
            "amp" => Some("&"),
            "lt" => Some("<"),
            "gt" => Some(">"),
            "quot" => Some("\""),
            "apos" => Some("'"),
            "nbsp" => Some(" "),
            _ => entity
                .strip_prefix("#x")
                .or_else(|| entity.strip_prefix("#X"))
                .and_then(|hex| u32::from_str_radix(hex, 16).ok())
                .or_else(|| entity.strip_prefix('#').and_then(|num| num.parse().ok()))
                .and_then(char::from_u32)
                .map(|_| ""),
        };
        match (replacement, entity) {
            (Some(value), "amp" | "lt" | "gt" | "quot" | "apos" | "nbsp") => out.push_str(value),
            (Some(_), _) => {
                if let Some(ch) = entity
                    .strip_prefix("#x")
                    .or_else(|| entity.strip_prefix("#X"))
                    .and_then(|hex| u32::from_str_radix(hex, 16).ok())
                    .or_else(|| entity.strip_prefix('#').and_then(|num| num.parse().ok()))
                    .and_then(char::from_u32)
                {
                    out.push(ch);
                } else {
                    out.push('&');
                    out.push_str(entity);
                    out.push(';');
                }
            }
            _ => {
                out.push('&');
                out.push_str(entity);
                out.push(';');
            }
        }
        at = end + 1;
    }
    out.push_str(&text[at..]);
    out
}

fn compact(text: &mut String) {
    let mut out = String::with_capacity(text.len());
    let mut blank = 0usize;
    for line in text.lines() {
        let line = line.split_whitespace().collect::<Vec<_>>().join(" ");
        if line.is_empty() {
            blank += 1;
            if blank > 1 {
                continue;
            }
        } else {
            blank = 0;
        }
        out.push_str(&line);
        out.push('\n');
    }
    *text = out.trim().to_string();
}

/// Extract every string value for `key` from a JSON document. The tree API is
/// the only caller, and it only needs the path list.
fn extract_json_strings(body: &str, key: &str) -> Vec<String> {
    let needle = format!("\"{key}\"");
    let mut out = Vec::new();
    let mut at = 0usize;
    while let Some(found) = body[at..].find(&needle) {
        let start = at + found + needle.len();
        let Some(colon) = body[start..].find(':').map(|i| start + i) else {
            break;
        };
        let rest = body[colon + 1..].trim_start();
        let Some(rest) = rest.strip_prefix('"') else {
            at = colon + 1;
            continue;
        };
        let mut value = String::new();
        let mut chars = rest.chars();
        while let Some(ch) = chars.next() {
            match ch {
                '"' => break,
                '\\' => match chars.next() {
                    Some('n') => value.push('\n'),
                    Some('t') => value.push('\t'),
                    Some('r') => value.push('\r'),
                    Some(other) => value.push(other),
                    None => break,
                },
                other => value.push(other),
            }
        }
        out.push(value);
        at = colon + 1;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn html_becomes_readable_text_and_links() {
        let page = "<html><head><title>A &amp; B</title><style>x{}</style></head>\
                    <body><h1>Hello</h1><p>one <b>two</b></p>\
                    <a href=\"/docs/x\">X</a></body></html>";
        assert_eq!(html_title(page), "A & B");
        let mut text = strip_html(page);
        compact(&mut text);
        assert!(text.contains("Hello"), "{text}");
        assert!(text.contains("one two"), "{text}");
        let links = extract_links("https://docs.example/a/b", page);
        assert_eq!(links[0].0, "https://docs.example/docs/x");
    }

    #[test]
    fn a_local_page_is_read_without_markup() {
        use std::io::{Read, Write};
        use std::net::TcpListener;
        let listener = TcpListener::bind("127.0.0.1:0").expect("a port");
        let port = listener.local_addr().expect("the address").port();
        let server = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().expect("a connection");
            let mut request = [0u8; 1024];
            let _ = socket.read(&mut request);
            let body = "<html><head><title>Local</title></head><body><h1>Hello</h1><a href=\"/next\">Next</a></body></html>";
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = socket.write_all(response.as_bytes());
        });
        let page = read_page(&format!("http://127.0.0.1:{port}/"), 0, 1000, None)
            .expect("the page is read");
        assert_eq!(page.title, "Local");
        assert!(page.text.contains("Hello"), "{}", page.text);
        assert_eq!(page.links[0].0, format!("http://127.0.0.1:{port}/next"));
        server.join().expect("the server");
    }

    #[test]
    fn a_download_is_written_and_checked() {
        use std::io::{Read, Write};
        use std::net::TcpListener;
        let body = b"download payload";
        let digest = crate::sha256::hex_digest(body);
        let listener = TcpListener::bind("127.0.0.1:0").expect("a port");
        let port = listener.local_addr().expect("the address").port();
        let server = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().expect("a connection");
            let mut request = [0u8; 1024];
            let _ = socket.read(&mut request);
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            let _ = socket.write_all(response.as_bytes());
            let _ = socket.write_all(body);
        });
        let path = std::env::temp_dir().join(format!(
            "linkr-web-download-{}.bin",
            std::process::id()
        ));
        let (bytes, observed, matched) = download_to(
            &format!("http://127.0.0.1:{port}/file"),
            &path,
            Some(&digest),
            body.len(),
        )
        .expect("the download succeeds");
        assert_eq!(bytes, body.len());
        assert_eq!(observed, digest);
        assert_eq!(matched, Some(true));
        let _ = std::fs::remove_file(path);
        server.join().expect("the server");
    }

    #[test]
    fn markdown_links_are_read() {
        assert_eq!(
            markdown_link("- [ROCK 5B](https://docs.radxa.com/rock5/rock5b)"),
            Some(("ROCK 5B", "https://docs.radxa.com/rock5/rock5b"))
        );
    }

    fn serve_raw(response: Vec<u8>) -> (u16, std::thread::JoinHandle<()>) {
        use std::io::{Read, Write};
        use std::net::TcpListener;
        let listener = TcpListener::bind("127.0.0.1:0").expect("a port");
        let port = listener.local_addr().expect("the address").port();
        let handle = std::thread::spawn(move || {
            let Ok((mut socket, _)) = listener.accept() else {
                return;
            };
            let mut request = [0u8; 2048];
            let _ = socket.read(&mut request);
            let _ = socket.write_all(&response);
            let _ = socket.flush();
        });
        (port, handle)
    }

    #[test]
    fn a_streamed_body_over_the_limit_is_refused_and_removed() {
        let response = b"HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nConnection: close\r\n\r\n0123456789abcdefghij".to_vec();
        let (port, server) = serve_raw(response);
        let path = std::env::temp_dir().join(format!(
            "linkr-web-over-limit-{}.bin",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&path);
        let outcome = download_to(
            &format!("http://127.0.0.1:{port}/file"),
            &path,
            None,
            10,
        );
        assert!(outcome.is_err(), "{outcome:?}");
        assert!(
            outcome.unwrap_err().contains("larger than"),
            "the limit was not named"
        );
        assert!(!path.exists(), "the partial file survived the refusal");
        server.join().expect("the server");
    }

    #[test]
    fn a_checksum_mismatch_removes_the_download() {
        let body = b"payload";
        let response = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\npayload",
            body.len()
        )
        .into_bytes();
        let (port, server) = serve_raw(response);
        let path = std::env::temp_dir().join(format!(
            "linkr-web-bad-digest-{}.bin",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&path);
        let wrong = "0".repeat(64);
        let outcome = download_to(
            &format!("http://127.0.0.1:{port}/file"),
            &path,
            Some(&wrong),
            body.len(),
        );
        assert!(outcome.is_err(), "{outcome:?}");
        assert!(outcome.unwrap_err().contains("SHA-256 mismatch"));
        assert!(!path.exists(), "a mismatched file was left on disk");
        server.join().expect("the server");
    }

    #[test]
    fn a_unicode_find_walks_characters_not_lowercase_bytes() {
        let text = "İstanbul NEEDLE here";
        let response = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            text.len(),
            text
        )
        .into_bytes();
        let (port, server) = serve_raw(response);
        let page = read_page(
            &format!("http://127.0.0.1:{port}/"),
            0,
            1000,
            Some("needle"),
        )
        .expect("the page is read");
        assert!(page.text.contains("NEEDLE"), "{}", page.text);
        server.join().expect("the server");
    }

    #[test]
    fn search_docs_in_requires_both_board_and_query() {
        let tree = r#"{"tree":[
            {"path":"rock5/guide.md"},
            {"path":"rock4/guide.md"},
            {"path":"rock5/other.mdx"},
            {"path":"rock5/image.png"}
        ]}"#;
        let result = search_docs_in("guide", "rock5", None, true, 12, tree);
        assert!(result.contains("rock5/guide.md"), "{result}");
        assert!(!result.contains("rock4/guide.md"), "{result}");
        assert!(!result.contains("rock5/other.mdx"), "{result}");
        assert!(!result.contains("rock5/image.png"), "{result}");

        let index = "- [Rock 5B guide](https://docs.radxa.com/rock5/guide)\n- [Rock 4 guide](https://docs.radxa.com/rock4/guide)\n";
        let result = search_docs_in("guide", "rock5", Some("en"), false, 12, index);
        assert!(result.contains("rock5/guide"), "{result}");
        assert!(!result.contains("rock4/guide"), "{result}");

        let none = search_docs_in("zzz", "rock5", None, true, 12, tree);
        assert!(none.contains("No result"), "{none}");
    }
}
