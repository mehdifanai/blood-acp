use std::io::{self, BufRead, Write};

fn extract_u64_field(s: &str, key: &str) -> Option<u64> {
    let pat = format!("\"{}\"", key);
    let idx = s.find(&pat)?;
    let rest = s[idx + pat.len()..].trim_start();
    let rest = rest.strip_prefix(':')?.trim_start();
    let end = rest.find(|c: char| !c.is_ascii_digit()).unwrap_or(rest.len());
    if end == 0 { None } else { rest[..end].parse().ok() }
}

fn extract_str_field<'a>(s: &'a str, key: &str) -> Option<&'a str> {
    let pat = format!("\"{}\"", key);
    let idx = s.find(&pat)?;
    let rest = s[idx + pat.len()..].trim_start();
    let rest = rest.strip_prefix(':')?.trim_start();
    let rest = rest.strip_prefix('"')?;
    let mut esc = false;
    for (i, ch) in rest.char_indices() {
        if esc {
            esc = false;
            continue;
        }
        if ch == '\\' {
            esc = true;
        } else if ch == '"' {
            return Some(&rest[..i]);
        }
    }
    None
}

fn json_escape(s: &str, out: &mut String) {
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            _ => out.push(c),
        }
    }
}

fn handle_line(line: &str, out: &mut Vec<u8>) {
    let trimmed = line.trim().trim_start_matches('\u{feff}').trim();
    if trimmed.is_empty() {
        return;
    }
    if !trimmed.starts_with('{') || extract_str_field(trimmed, "jsonrpc") != Some("2.0") {
        let _ = writeln!(
            out,
            "{{\"jsonrpc\":\"2.0\",\"id\":null,\"error\":{{\"code\":-32700,\"message\":\"parse error\"}}}}"
        );
        return;
    }
    let id = extract_u64_field(trimmed, "id");
    let Some(method) = extract_str_field(trimmed, "method") else {
        let _ = writeln!(
            out,
            "{{\"jsonrpc\":\"2.0\",\"id\":null,\"error\":{{\"code\":-32600,\"message\":\"missing method\"}}}}"
        );
        return;
    };
    match method {
        "initialize" => {
            if let Some(req_id) = id {
                let _ = writeln!(
                    out,
                    "{{\"jsonrpc\":\"2.0\",\"id\":{},\"result\":{{\"protocolVersion\":1,\"agentCapabilities\":{{\"loadSession\":false,\"promptCapabilities\":{{\"image\":false,\"embeddedContext\":false}}}},\"agentInfo\":{{\"name\":\"rust-stdlib-echo\",\"version\":\"1.89.0\"}}}}}}",
                    req_id
                );
            }
        }
        "session/new" => {
            if let Some(req_id) = id {
                let _ = writeln!(
                    out,
                    "{{\"jsonrpc\":\"2.0\",\"id\":{},\"result\":{{\"sessionId\":\"sess_rust_01\"}}}}",
                    req_id
                );
            }
        }
        "session/prompt" => {
            if let Some(req_id) = id {
                let sess = extract_str_field(trimmed, "sessionId").unwrap_or("sess_rust_01");
                let txt = extract_str_field(trimmed, "text").unwrap_or("");
                let mut esc_txt = String::with_capacity(txt.len() + 20);
                esc_txt.push_str("echo(rust): ");
                json_escape(txt, &mut esc_txt);
                let _ = write!(
                    out,
                    "{{\"jsonrpc\":\"2.0\",\"method\":\"session/update\",\"params\":{{\"sessionId\":\"{}\",\"update\":{{\"sessionUpdate\":\"agent_message_chunk\",\"content\":{{\"type\":\"text\",\"text\":\"{}\"}}}}}}}}\n{{\"jsonrpc\":\"2.0\",\"id\":{},\"result\":{{\"stopReason\":\"end_turn\"}}}}\n",
                    sess, esc_txt, req_id
                );
            }
        }
        "session/cancel" => {}
        _ => {
            if let Some(req_id) = id {
                let _ = writeln!(
                    out,
                    "{{\"jsonrpc\":\"2.0\",\"id\":{},\"error\":{{\"code\":-32601,\"message\":\"method not found\"}}}}",
                    req_id
                );
            }
        }
    }
}

fn main() {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut reader = stdin.lock();
    let mut writer = stdout.lock();
    let mut line = String::with_capacity(512);
    let mut out = Vec::with_capacity(1024);
    loop {
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) => break,
            Ok(_) => {
                out.clear();
                handle_line(&line, &mut out);
                if !out.is_empty() {
                    if writer.write_all(&out).is_err() || writer.flush().is_err() {
                        break;
                    }
                }
            }
            Err(_) => break,
        }
    }
}
