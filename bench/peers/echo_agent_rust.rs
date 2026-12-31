use std::io::{self, BufRead, Write};

fn skip_ws(b: &[u8], mut i: usize) -> usize {
    while i < b.len() && matches!(b[i], b' ' | b'\t' | b'\r' | b'\n') {
        i += 1;
    }
    i
}

fn scan_json_string(b: &[u8], start_quote: usize) -> Option<(String, usize)> {
    if start_quote >= b.len() || b[start_quote] != b'"' {
        return None;
    }
    let mut i = start_quote + 1;
    let mut out = Vec::with_capacity(32);
    while i < b.len() {
        let c = b[i];
        if c == b'"' {
            let s = String::from_utf8(out).ok()?;
            return Some((s, i + 1));
        }
        if c == b'\\' {
            i += 1;
            if i >= b.len() {
                return None;
            }
            match b[i] {
                b'"' => out.push(b'"'),
                b'\\' => out.push(b'\\'),
                b'/' => out.push(b'/'),
                b'b' => out.push(0x08),
                b'f' => out.push(0x0c),
                b'n' => out.push(b'\n'),
                b'r' => out.push(b'\r'),
                b't' => out.push(b'\t'),
                b'u' => {
                    if i + 4 >= b.len() {
                        return None;
                    }
                    let hex = std::str::from_utf8(&b[i + 1..i + 5]).ok()?;
                    let cp = u32::from_str_radix(hex, 16).ok()?;
                    if let Some(ch) = char::from_u32(cp) {
                        let mut buf = [0u8; 4];
                        out.extend_from_slice(ch.encode_utf8(&mut buf).as_bytes());
                    }
                    i += 4;
                }
                other => out.push(other),
            }
        } else {
            out.push(c);
        }
        i += 1;
    }
    None
}

fn find_key_value_offset(s: &str, target_key: &str) -> Option<usize> {
    let b = s.as_bytes();
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'"' {
            let (val, next_i) = scan_json_string(b, i)?;
            let after_key = skip_ws(b, next_i);
            if after_key < b.len() && b[after_key] == b':' {
                if val == target_key {
                    return Some(skip_ws(b, after_key + 1));
                }
                i = after_key + 1;
                continue;
            }
            i = next_i;
            continue;
        }
        i += 1;
    }
    None
}

fn extract_u64_field(s: &str, key: &str) -> Option<u64> {
    let pos = find_key_value_offset(s, key)?;
    let b = &s.as_bytes()[pos..];
    let end = b.iter().position(|c| !c.is_ascii_digit()).unwrap_or(b.len());
    if end == 0 {
        None
    } else {
        std::str::from_utf8(&b[..end]).ok()?.parse().ok()
    }
}

fn extract_str_field(s: &str, key: &str) -> Option<String> {
    let pos = find_key_value_offset(s, key)?;
    let (val, _) = scan_json_string(s.as_bytes(), pos)?;
    Some(val)
}

fn json_escape(s: &str, out: &mut Vec<u8>) {
    for c in s.chars() {
        match c {
            '"' => out.extend_from_slice(b"\\\""),
            '\\' => out.extend_from_slice(b"\\\\"),
            '\n' => out.extend_from_slice(b"\\n"),
            '\r' => out.extend_from_slice(b"\\r"),
            '\t' => out.extend_from_slice(b"\\t"),
            c if (c as u32) < 0x20 => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => {
                let mut buf = [0u8; 4];
                out.extend_from_slice(c.encode_utf8(&mut buf).as_bytes());
            }
        }
    }
}

fn handle_line(line: &str, out: &mut Vec<u8>) {
    let trimmed = line.trim().trim_start_matches('\u{feff}').trim();
    if trimmed.is_empty() {
        return;
    }
    if !trimmed.starts_with('{') || extract_str_field(trimmed, "jsonrpc").as_deref() != Some("2.0") {
        let _ = writeln!(
            out,
            "{{\"jsonrpc\":\"2.0\",\"id\":null,\"error\":{{\"code\":-32700,\"message\":\"parse error\"}}}}"
        );
        return;
    }
    let id = extract_u64_field(trimmed, "id");
    let Some(method) = extract_str_field(trimmed, "method") else {
        if let Some(req_id) = id {
            let _ = writeln!(
                out,
                "{{\"jsonrpc\":\"2.0\",\"id\":{},\"error\":{{\"code\":-32600,\"message\":\"missing method\"}}}}",
                req_id
            );
        } else {
            let _ = writeln!(
                out,
                "{{\"jsonrpc\":\"2.0\",\"id\":null,\"error\":{{\"code\":-32600,\"message\":\"missing method\"}}}}"
            );
        }
        return;
    };
    match method.as_str() {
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
                let sess = extract_str_field(trimmed, "sessionId").unwrap_or_else(|| "sess_rust_01".to_string());
                let txt = extract_str_field(trimmed, "text").unwrap_or_default();
                out.extend_from_slice(b"{\"jsonrpc\":\"2.0\",\"method\":\"session/update\",\"params\":{\"sessionId\":\"");
                json_escape(&sess, out);
                out.extend_from_slice(b"\",\"update\":{\"sessionUpdate\":\"agent_message_chunk\",\"content\":{\"type\":\"text\",\"text\":\"echo(rust): ");
                json_escape(&txt, out);
                out.extend_from_slice(b"\"}}}}\n");
                let _ = writeln!(
                    out,
                    "{{\"jsonrpc\":\"2.0\",\"id\":{},\"result\":{{\"stopReason\":\"end_turn\"}}}}",
                    req_id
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
