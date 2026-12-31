#![forbid(unsafe_code)]

use std::io::{self, Read, Write};

const IO_BUF_CAP: usize = 65_536;
const FLUSH_WATERMARK: usize = 60 * 1024;
const MAX_FRAME_BYTES: usize = 1_048_576;
const MAX_DEPTH: usize = 64;

#[inline]
fn is_json_ws(c: u8) -> bool {
    matches!(c, b' ' | b'\t' | b'\n' | b'\r')
}

#[inline]
fn skip_ws(b: &[u8], mut i: usize) -> usize {
    while i < b.len() && is_json_ws(b[i]) {
        i += 1;
    }
    i
}

#[inline]
fn trim_bom_ws(b: &[u8]) -> &[u8] {
    let len = b.len();
    if len == 0 {
        return b;
    }
    if b[0] > 0x20 && b[0] != 0xEF && b[len - 1] > 0x20 {
        return b;
    }
    let mut start = 0;
    while start < len && is_json_ws(b[start]) {
        start += 1;
    }
    if start + 3 <= len && b[start] == 0xEF && b[start + 1] == 0xBB && b[start + 2] == 0xBF {
        start += 3;
        while start < len && is_json_ws(b[start]) {
            start += 1;
        }
    }
    let mut end = len;
    while end > start && is_json_ws(b[end - 1]) {
        end -= 1;
    }
    &b[start..end]
}

#[inline]
fn hex_val(c: u8) -> Option<u32> {
    match c {
        b'0'..=b'9' => Some((c - b'0') as u32),
        b'a'..=b'f' => Some((c - b'a' + 10) as u32),
        b'A'..=b'F' => Some((c - b'A' + 10) as u32),
        _ => None,
    }
}

#[inline]
fn parse_hex4(b: &[u8], pos: usize) -> Option<u32> {
    if pos + 4 > b.len() {
        return None;
    }
    let h0 = hex_val(b[pos])?;
    let h1 = hex_val(b[pos + 1])?;
    let h2 = hex_val(b[pos + 2])?;
    let h3 = hex_val(b[pos + 3])?;
    Some((h0 << 12) | (h1 << 8) | (h2 << 4) | h3)
}

#[inline]
fn push_utf8_scalar(out: &mut Vec<u8>, cp: u32) {
    if cp < 0x80 {
        out.push(cp as u8);
    } else if cp < 0x800 {
        out.push((0xC0 | (cp >> 6)) as u8);
        out.push((0x80 | (cp & 0x3F)) as u8);
    } else if cp < 0x10000 {
        out.push((0xE0 | (cp >> 12)) as u8);
        out.push((0x80 | ((cp >> 6) & 0x3F)) as u8);
        out.push((0x80 | (cp & 0x3F)) as u8);
    } else {
        out.push((0xF0 | (cp >> 18)) as u8);
        out.push((0x80 | ((cp >> 12) & 0x3F)) as u8);
        out.push((0x80 | ((cp >> 6) & 0x3F)) as u8);
        out.push((0x80 | (cp & 0x3F)) as u8);
    }
}

#[inline]
fn validate_utf8_seq(b: &[u8], i: usize) -> Option<usize> {
    let n = b.len();
    let b0 = b[i];
    if (0xC2..=0xDF).contains(&b0) {
        if i + 2 > n || (b[i + 1] & 0xC0) != 0x80 {
            return None;
        }
        Some(2)
    } else if b0 == 0xE0 {
        if i + 3 > n || !(0xA0..=0xBF).contains(&b[i + 1]) || (b[i + 2] & 0xC0) != 0x80 {
            return None;
        }
        Some(3)
    } else if (0xE1..=0xEC).contains(&b0) || (0xEE..=0xEF).contains(&b0) {
        if i + 3 > n || (b[i + 1] & 0xC0) != 0x80 || (b[i + 2] & 0xC0) != 0x80 {
            return None;
        }
        Some(3)
    } else if b0 == 0xED {
        if i + 3 > n || !(0x80..=0x9F).contains(&b[i + 1]) || (b[i + 2] & 0xC0) != 0x80 {
            return None;
        }
        Some(3)
    } else if b0 == 0xF0 {
        if i + 4 > n
            || !(0x90..=0xBF).contains(&b[i + 1])
            || (b[i + 2] & 0xC0) != 0x80
            || (b[i + 3] & 0xC0) != 0x80
        {
            return None;
        }
        Some(4)
    } else if (0xF1..=0xF3).contains(&b0) {
        if i + 4 > n
            || (b[i + 1] & 0xC0) != 0x80
            || (b[i + 2] & 0xC0) != 0x80
            || (b[i + 3] & 0xC0) != 0x80
        {
            return None;
        }
        Some(4)
    } else if b0 == 0xF4 {
        if i + 4 > n
            || !(0x80..=0x8F).contains(&b[i + 1])
            || (b[i + 2] & 0xC0) != 0x80
            || (b[i + 3] & 0xC0) != 0x80
        {
            return None;
        }
        Some(4)
    } else {
        None
    }
}

#[derive(Clone, Copy, Default)]
struct StrSpan {
    present: bool,
    from_arena: bool,
    offset: u32,
    len: u32,
    has_escape: bool,
}

impl StrSpan {
    #[inline]
    fn as_bytes<'a>(&self, b: &'a [u8], arena: &'a [u8]) -> &'a [u8] {
        let start = self.offset as usize;
        let end = start + (self.len as usize);
        if self.from_arena {
            &arena[start..end]
        } else {
            &b[start..end]
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum MethodKind {
    Unset,
    InvalidType,
    Initialize,
    SessionNew,
    SessionPrompt,
    SessionCancel,
    Unknown,
}

#[inline]
fn classify_method_bytes(m: &[u8]) -> MethodKind {
    match m {
        b"session/prompt" => MethodKind::SessionPrompt,
        b"session/new" => MethodKind::SessionNew,
        b"initialize" => MethodKind::Initialize,
        b"session/cancel" => MethodKind::SessionCancel,
        _ => MethodKind::Unknown,
    }
}

#[inline]
fn parse_u64_span(b: &[u8], start: usize, end: usize) -> Option<u64> {
    if start >= end || end > b.len() {
        return None;
    }
    let len = end - start;
    if len > 20 || (len > 1 && b[start] == b'0') {
        return None;
    }
    let limit = if len == 20 { start + 19 } else { end };
    let mut acc: u64 = 0;
    let mut i = start;
    while i < limit {
        let c = b[i];
        if !c.is_ascii_digit() {
            return None;
        }
        acc = acc * 10 + (c - b'0') as u64;
        i += 1;
    }
    if len == 20 {
        let last = b[start + 19];
        if !last.is_ascii_digit() {
            return None;
        }
        let d = (last - b'0') as u64;
        if acc > 1_844_674_407_370_955_161 || (acc == 1_844_674_407_370_955_161 && d > 5) {
            return None;
        }
        acc = acc * 10 + d;
    }
    Some(acc)
}

#[inline]
fn scan_number(b: &[u8], start: usize) -> Option<usize> {
    let n = b.len();
    let mut i = start;
    if i < n && b[i] == b'-' {
        i += 1;
    }
    if i >= n {
        return None;
    }
    if b[i] == b'0' {
        i += 1;
    } else if (b'1'..=b'9').contains(&b[i]) {
        i += 1;
        while i < n && b[i].is_ascii_digit() {
            i += 1;
        }
    } else {
        return None;
    }
    if i < n && b[i] == b'.' {
        i += 1;
        if i >= n || !b[i].is_ascii_digit() {
            return None;
        }
        while i < n && b[i].is_ascii_digit() {
            i += 1;
        }
    }
    if i < n && (b[i] == b'e' || b[i] == b'E') {
        i += 1;
        if i < n && (b[i] == b'+' || b[i] == b'-') {
            i += 1;
        }
        if i >= n || !b[i].is_ascii_digit() {
            return None;
        }
        while i < n && b[i].is_ascii_digit() {
            i += 1;
        }
    }
    Some(i)
}

#[inline]
fn push_u64_ascii(out: &mut Vec<u8>, mut val: u64) {
    if val == 0 {
        out.push(b'0');
        return;
    }
    let mut buf = [0u8; 20];
    let mut pos = 20;
    while val > 0 {
        pos -= 1;
        buf[pos] = b'0' + (val % 10) as u8;
        val /= 10;
    }
    out.extend_from_slice(&buf[pos..]);
}

#[inline]
fn push_json_escaped(s: &[u8], out: &mut Vec<u8>) {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut run_start = 0;
    for (idx, &c) in s.iter().enumerate() {
        let esc: Option<&[u8]> = match c {
            b'"' => Some(b"\\\""),
            b'\\' => Some(b"\\\\"),
            0x08 => Some(b"\\b"),
            0x0C => Some(b"\\f"),
            b'\n' => Some(b"\\n"),
            b'\r' => Some(b"\\r"),
            b'\t' => Some(b"\\t"),
            c if c < 0x20 => {
                if idx > run_start {
                    out.extend_from_slice(&s[run_start..idx]);
                }
                let seq = [b'\\', b'u', b'0', b'0', HEX[(c >> 4) as usize], HEX[(c & 0x0F) as usize]];
                out.extend_from_slice(&seq);
                run_start = idx + 1;
                continue;
            }
            _ => None,
        };
        if let Some(rep) = esc {
            if idx > run_start {
                out.extend_from_slice(&s[run_start..idx]);
            }
            out.extend_from_slice(rep);
            run_start = idx + 1;
        }
    }
    if run_start < s.len() {
        out.extend_from_slice(&s[run_start..]);
    }
}

#[inline]
fn push_span_json_interior(b: &[u8], arena: &[u8], span: StrSpan, out: &mut Vec<u8>) {
    if !span.has_escape {
        let start = span.offset as usize;
        let end = start + (span.len as usize);
        out.extend_from_slice(&b[start..end]);
    } else {
        push_json_escaped(span.as_bytes(b, arena), out);
    }
}

struct ParserState {
    arena: Vec<u8>,
    keys: Vec<StrSpan>,
}

impl ParserState {
    fn new() -> Self {
        Self {
            arena: Vec::with_capacity(512),
            keys: Vec::with_capacity(64),
        }
    }

    #[inline]
    fn reset(&mut self) {
        self.arena.clear();
        self.keys.clear();
    }

    #[inline]
    fn scan_string(&mut self, b: &[u8], start: usize) -> Option<(StrSpan, usize)> {
        let n = b.len();
        if start >= n || b[start] != b'"' {
            return None;
        }
        let mut i = start + 1;
        while i < n {
            let c = b[i];
            if (0x20..0x80).contains(&c) && c != b'"' && c != b'\\' {
                i += 1;
            } else {
                break;
            }
        }
        if i < n && b[i] == b'"' {
            let s0 = start + 1;
            return Some((
                StrSpan {
                    present: true,
                    from_arena: false,
                    offset: s0 as u32,
                    len: (i - s0) as u32,
                    has_escape: false,
                },
                i + 1,
            ));
        }

        let mut has_escape = false;
        let mut arena_start = 0usize;
        while i < n {
            let c = b[i];
            if c == b'"' {
                if !has_escape {
                    let s0 = start + 1;
                    return Some((
                        StrSpan {
                            present: true,
                            from_arena: false,
                            offset: s0 as u32,
                            len: (i - s0) as u32,
                            has_escape: false,
                        },
                        i + 1,
                    ));
                }
                let alen = self.arena.len() - arena_start;
                return Some((
                    StrSpan {
                        present: true,
                        from_arena: true,
                        offset: arena_start as u32,
                        len: alen as u32,
                        has_escape: true,
                    },
                    i + 1,
                ));
            }
            if c < 0x20 {
                return None;
            }
            if c == b'\\' {
                if !has_escape {
                    has_escape = true;
                    arena_start = self.arena.len();
                    self.arena.extend_from_slice(&b[start + 1..i]);
                }
                i += 1;
                if i >= n {
                    return None;
                }
                match b[i] {
                    b'"' => {
                        self.arena.push(b'"');
                        i += 1;
                    }
                    b'\\' => {
                        self.arena.push(b'\\');
                        i += 1;
                    }
                    b'/' => {
                        self.arena.push(b'/');
                        i += 1;
                    }
                    b'b' => {
                        self.arena.push(0x08);
                        i += 1;
                    }
                    b'f' => {
                        self.arena.push(0x0C);
                        i += 1;
                    }
                    b'n' => {
                        self.arena.push(b'\n');
                        i += 1;
                    }
                    b'r' => {
                        self.arena.push(b'\r');
                        i += 1;
                    }
                    b't' => {
                        self.arena.push(b'\t');
                        i += 1;
                    }
                    b'u' => {
                        let cp1 = parse_hex4(b, i + 1)?;
                        if (0xD800..=0xDBFF).contains(&cp1) {
                            if i + 6 >= n || b[i + 5] != b'\\' || b[i + 6] != b'u' {
                                return None;
                            }
                            let cp2 = parse_hex4(b, i + 7)?;
                            if !(0xDC00..=0xDFFF).contains(&cp2) {
                                return None;
                            }
                            let scalar = 0x10000 + ((cp1 - 0xD800) << 10) + (cp2 - 0xDC00);
                            push_utf8_scalar(&mut self.arena, scalar);
                            i += 11;
                        } else if (0xDC00..=0xDFFF).contains(&cp1) {
                            return None;
                        } else {
                            push_utf8_scalar(&mut self.arena, cp1);
                            i += 5;
                        }
                    }
                    _ => return None,
                }
            } else if c < 0x80 {
                let run_start = i;
                i += 1;
                while i < n {
                    let d = b[i];
                    if (0x20..0x80).contains(&d) && d != b'"' && d != b'\\' {
                        i += 1;
                    } else {
                        break;
                    }
                }
                if has_escape {
                    self.arena.extend_from_slice(&b[run_start..i]);
                }
            } else {
                let seq_len = validate_utf8_seq(b, i)?;
                if has_escape {
                    self.arena.extend_from_slice(&b[i..i + seq_len]);
                }
                i += seq_len;
            }
        }
        None
    }

    #[inline]
    fn record_unique_key(&mut self, b: &[u8], key: StrSpan, key_base: usize) -> bool {
        if self.keys.len() - key_base >= 256 {
            return false;
        }
        let needle = key.as_bytes(b, &self.arena);
        for prev in &self.keys[key_base..] {
            if prev.as_bytes(b, &self.arena) == needle {
                return false;
            }
        }
        self.keys.push(key);
        true
    }

    fn scan_val(&mut self, b: &[u8], start: usize, depth: usize) -> Option<usize> {
        let i = skip_ws(b, start);
        if i >= b.len() {
            return None;
        }
        match b[i] {
            b'"' => self.scan_string(b, i).map(|(_, next)| next),
            b'-' | b'0'..=b'9' => scan_number(b, i),
            b't' => (i + 4 <= b.len() && &b[i..i + 4] == b"true").then_some(i + 4),
            b'f' => (i + 5 <= b.len() && &b[i..i + 5] == b"false").then_some(i + 5),
            b'n' => (i + 4 <= b.len() && &b[i..i + 4] == b"null").then_some(i + 4),
            b'[' => {
                if depth >= MAX_DEPTH {
                    return None;
                }
                let mut p = skip_ws(b, i + 1);
                if p < b.len() && b[p] == b']' {
                    return Some(p + 1);
                }
                loop {
                    let next_p = self.scan_val(b, p, depth + 1)?;
                    p = skip_ws(b, next_p);
                    if p >= b.len() {
                        return None;
                    }
                    if b[p] == b']' {
                        return Some(p + 1);
                    }
                    if b[p] != b',' {
                        return None;
                    }
                    p += 1;
                }
            }
            b'{' => {
                if depth >= MAX_DEPTH {
                    return None;
                }
                let mut p = skip_ws(b, i + 1);
                if p < b.len() && b[p] == b'}' {
                    return Some(p + 1);
                }
                let key_base = self.keys.len();
                loop {
                    p = skip_ws(b, p);
                    let (kspan, after_k) = self.scan_string(b, p)?;
                    if !self.record_unique_key(b, kspan, key_base) {
                        return None;
                    }
                    p = skip_ws(b, after_k);
                    if p >= b.len() || b[p] != b':' {
                        return None;
                    }
                    let after_v = self.scan_val(b, p + 1, depth + 1)?;
                    p = skip_ws(b, after_v);
                    if p >= b.len() {
                        return None;
                    }
                    if b[p] == b'}' {
                        self.keys.truncate(key_base);
                        return Some(p + 1);
                    }
                    if b[p] != b',' {
                        return None;
                    }
                    p += 1;
                }
            }
            _ => None,
        }
    }

    fn scan_bool_or_null(&mut self, b: &[u8], start: usize, depth: usize, schema_ok: &mut bool) -> Option<usize> {
        let vs = skip_ws(b, start);
        let ve = self.scan_val(b, vs, depth)?;
        if !matches!(b[vs], b't' | b'f' | b'n') {
            *schema_ok = false;
        }
        Some(ve)
    }

    fn scan_str_or_null(&mut self, b: &[u8], start: usize, depth: usize, schema_ok: &mut bool) -> Option<usize> {
        let vs = skip_ws(b, start);
        let ve = self.scan_val(b, vs, depth)?;
        if !matches!(b[vs], b'"' | b'n') {
            *schema_ok = false;
        }
        Some(ve)
    }

    fn scan_fs_caps(&mut self, b: &[u8], start: usize, depth: usize, schema_ok: &mut bool) -> Option<usize> {
        let s = skip_ws(b, start);
        if s >= b.len() {
            return None;
        }
        if b[s] == b'n' {
            return self.scan_val(b, s, depth);
        }
        if b[s] != b'{' {
            *schema_ok = false;
            return self.scan_val(b, s, depth);
        }
        if depth >= MAX_DEPTH {
            return None;
        }
        let mut p = skip_ws(b, s + 1);
        if p < b.len() && b[p] == b'}' {
            return Some(p + 1);
        }
        let key_base = self.keys.len();
        loop {
            p = skip_ws(b, p);
            let (kspan, after_k) = self.scan_string(b, p)?;
            if !self.record_unique_key(b, kspan, key_base) {
                return None;
            }
            let colon = skip_ws(b, after_k);
            if colon >= b.len() || b[colon] != b':' {
                return None;
            }
            let kbytes = kspan.as_bytes(b, &self.arena);
            let ve = if kbytes == b"readTextFile" || kbytes == b"writeTextFile" {
                self.scan_bool_or_null(b, colon + 1, depth + 1, schema_ok)?
            } else {
                self.scan_val(b, colon + 1, depth + 1)?
            };
            p = skip_ws(b, ve);
            if p >= b.len() {
                return None;
            }
            if b[p] == b'}' {
                self.keys.truncate(key_base);
                return Some(p + 1);
            }
            if b[p] != b',' {
                return None;
            }
            p += 1;
        }
    }

    fn scan_client_caps(&mut self, b: &[u8], start: usize, depth: usize, schema_ok: &mut bool) -> Option<usize> {
        let s = skip_ws(b, start);
        if s >= b.len() {
            return None;
        }
        if b[s] == b'n' {
            return self.scan_val(b, s, depth);
        }
        if b[s] != b'{' {
            *schema_ok = false;
            return self.scan_val(b, s, depth);
        }
        if depth >= MAX_DEPTH {
            return None;
        }
        let mut p = skip_ws(b, s + 1);
        if p < b.len() && b[p] == b'}' {
            return Some(p + 1);
        }
        let key_base = self.keys.len();
        loop {
            p = skip_ws(b, p);
            let (kspan, after_k) = self.scan_string(b, p)?;
            if !self.record_unique_key(b, kspan, key_base) {
                return None;
            }
            let colon = skip_ws(b, after_k);
            if colon >= b.len() || b[colon] != b':' {
                return None;
            }
            let kbytes = kspan.as_bytes(b, &self.arena);
            let ve = if kbytes == b"terminal" {
                self.scan_bool_or_null(b, colon + 1, depth + 1, schema_ok)?
            } else if kbytes == b"fs" {
                self.scan_fs_caps(b, colon + 1, depth + 1, schema_ok)?
            } else {
                self.scan_val(b, colon + 1, depth + 1)?
            };
            p = skip_ws(b, ve);
            if p >= b.len() {
                return None;
            }
            if b[p] == b'}' {
                self.keys.truncate(key_base);
                return Some(p + 1);
            }
            if b[p] != b',' {
                return None;
            }
            p += 1;
        }
    }

    fn scan_client_info(&mut self, b: &[u8], start: usize, depth: usize, schema_ok: &mut bool) -> Option<usize> {
        let s = skip_ws(b, start);
        if s >= b.len() {
            return None;
        }
        if b[s] == b'n' {
            return self.scan_val(b, s, depth);
        }
        if b[s] != b'{' {
            *schema_ok = false;
            return self.scan_val(b, s, depth);
        }
        if depth >= MAX_DEPTH {
            return None;
        }
        let mut p = skip_ws(b, s + 1);
        if p < b.len() && b[p] == b'}' {
            return Some(p + 1);
        }
        let key_base = self.keys.len();
        loop {
            p = skip_ws(b, p);
            let (kspan, after_k) = self.scan_string(b, p)?;
            if !self.record_unique_key(b, kspan, key_base) {
                return None;
            }
            let colon = skip_ws(b, after_k);
            if colon >= b.len() || b[colon] != b':' {
                return None;
            }
            let kbytes = kspan.as_bytes(b, &self.arena);
            let ve = if kbytes == b"name" || kbytes == b"version" {
                self.scan_str_or_null(b, colon + 1, depth + 1, schema_ok)?
            } else {
                self.scan_val(b, colon + 1, depth + 1)?
            };
            p = skip_ws(b, ve);
            if p >= b.len() {
                return None;
            }
            if b[p] == b'}' {
                self.keys.truncate(key_base);
                return Some(p + 1);
            }
            if b[p] != b',' {
                return None;
            }
            p += 1;
        }
    }

    fn scan_init_params(&mut self, b: &[u8], start: usize, depth: usize, schema_ok: &mut bool) -> Option<usize> {
        let s = skip_ws(b, start);
        if s >= b.len() {
            return None;
        }
        if b[s] != b'{' {
            *schema_ok = false;
            return self.scan_val(b, s, depth);
        }
        if depth >= MAX_DEPTH {
            return None;
        }
        let mut p = skip_ws(b, s + 1);
        if p < b.len() && b[p] == b'}' {
            *schema_ok = false;
            return Some(p + 1);
        }
        let key_base = self.keys.len();
        let mut proto_ok = false;
        loop {
            p = skip_ws(b, p);
            let (kspan, after_k) = self.scan_string(b, p)?;
            if !self.record_unique_key(b, kspan, key_base) {
                return None;
            }
            let colon = skip_ws(b, after_k);
            if colon >= b.len() || b[colon] != b':' {
                return None;
            }
            let vs = skip_ws(b, colon + 1);
            let kbytes = kspan.as_bytes(b, &self.arena);
            let ve = if kbytes == b"protocolVersion" {
                let end_v = self.scan_val(b, vs, depth + 1)?;
                if parse_u64_span(b, vs, end_v).is_some() {
                    proto_ok = true;
                } else {
                    *schema_ok = false;
                }
                end_v
            } else if kbytes == b"clientCapabilities" {
                self.scan_client_caps(b, vs, depth + 1, schema_ok)?
            } else if kbytes == b"clientInfo" {
                self.scan_client_info(b, vs, depth + 1, schema_ok)?
            } else {
                self.scan_val(b, vs, depth + 1)?
            };
            p = skip_ws(b, ve);
            if p >= b.len() {
                return None;
            }
            if b[p] == b'}' {
                self.keys.truncate(key_base);
                if !proto_ok {
                    *schema_ok = false;
                }
                return Some(p + 1);
            }
            if b[p] != b',' {
                return None;
            }
            p += 1;
        }
    }

    fn scan_session_new_params(&mut self, b: &[u8], start: usize, depth: usize, schema_ok: &mut bool) -> Option<usize> {
        let s = skip_ws(b, start);
        if s >= b.len() {
            return None;
        }
        if b[s] != b'{' {
            *schema_ok = false;
            return self.scan_val(b, s, depth);
        }
        if depth >= MAX_DEPTH {
            return None;
        }
        let mut p = skip_ws(b, s + 1);
        if p < b.len() && b[p] == b'}' {
            *schema_ok = false;
            return Some(p + 1);
        }
        let key_base = self.keys.len();
        let mut cwd_ok = false;
        loop {
            p = skip_ws(b, p);
            let (kspan, after_k) = self.scan_string(b, p)?;
            if !self.record_unique_key(b, kspan, key_base) {
                return None;
            }
            let colon = skip_ws(b, after_k);
            if colon >= b.len() || b[colon] != b':' {
                return None;
            }
            let vs = skip_ws(b, colon + 1);
            let kbytes = kspan.as_bytes(b, &self.arena);
            let ve = if kbytes == b"cwd" {
                let end_v = self.scan_val(b, vs, depth + 1)?;
                if b[vs] == b'"' {
                    cwd_ok = true;
                } else {
                    *schema_ok = false;
                }
                end_v
            } else if kbytes == b"mcpServers" {
                let end_v = self.scan_val(b, vs, depth + 1)?;
                if !matches!(b[vs], b'[' | b'n') {
                    *schema_ok = false;
                }
                end_v
            } else {
                self.scan_val(b, vs, depth + 1)?
            };
            p = skip_ws(b, ve);
            if p >= b.len() {
                return None;
            }
            if b[p] == b'}' {
                self.keys.truncate(key_base);
                if !cwd_ok {
                    *schema_ok = false;
                }
                return Some(p + 1);
            }
            if b[p] != b',' {
                return None;
            }
            p += 1;
        }
    }

    fn scan_prompt_elem(
        &mut self,
        b: &[u8],
        start: usize,
        depth: usize,
        schema_ok: &mut bool,
        first_text: &mut StrSpan,
    ) -> Option<usize> {
        let s = skip_ws(b, start);
        if s >= b.len() {
            return None;
        }
        if b[s] != b'{' {
            *schema_ok = false;
            return self.scan_val(b, s, depth);
        }
        if depth >= MAX_DEPTH {
            return None;
        }
        let mut p = skip_ws(b, s + 1);
        if p < b.len() && b[p] == b'}' {
            *schema_ok = false;
            return Some(p + 1);
        }
        let key_base = self.keys.len();
        let mut type_span = StrSpan::default();
        let mut text_span = StrSpan::default();
        let mut type_is_str = false;
        let mut text_is_str = false;
        loop {
            p = skip_ws(b, p);
            let (kspan, after_k) = self.scan_string(b, p)?;
            if !self.record_unique_key(b, kspan, key_base) {
                return None;
            }
            let colon = skip_ws(b, after_k);
            if colon >= b.len() || b[colon] != b':' {
                return None;
            }
            let vs = skip_ws(b, colon + 1);
            if vs >= b.len() {
                return None;
            }
            let kbytes = kspan.as_bytes(b, &self.arena);
            let ve = if kbytes == b"type" {
                if b[vs] == b'"' {
                    let (vspan, end_s) = self.scan_string(b, vs)?;
                    type_span = vspan;
                    type_is_str = true;
                    end_s
                } else {
                    *schema_ok = false;
                    self.scan_val(b, vs, depth + 1)?
                }
            } else if kbytes == b"text" {
                if b[vs] == b'"' {
                    let (vspan, end_s) = self.scan_string(b, vs)?;
                    text_span = vspan;
                    text_is_str = true;
                    end_s
                } else {
                    self.scan_val(b, vs, depth + 1)?
                }
            } else {
                self.scan_val(b, vs, depth + 1)?
            };
            p = skip_ws(b, ve);
            if p >= b.len() {
                return None;
            }
            if b[p] == b'}' {
                self.keys.truncate(key_base);
                if !type_is_str {
                    *schema_ok = false;
                } else if type_span.as_bytes(b, &self.arena) == b"text" {
                    if !text_is_str {
                        *schema_ok = false;
                    } else if !first_text.present {
                        *first_text = text_span;
                    }
                }
                return Some(p + 1);
            }
            if b[p] != b',' {
                return None;
            }
            p += 1;
        }
    }

    fn scan_prompt_array(
        &mut self,
        b: &[u8],
        start: usize,
        depth: usize,
        schema_ok: &mut bool,
        first_text: &mut StrSpan,
    ) -> Option<usize> {
        let s = skip_ws(b, start);
        if s >= b.len() {
            return None;
        }
        if b[s] != b'[' {
            *schema_ok = false;
            return self.scan_val(b, s, depth);
        }
        if depth >= MAX_DEPTH {
            return None;
        }
        let mut p = skip_ws(b, s + 1);
        if p < b.len() && b[p] == b']' {
            *schema_ok = false;
            return Some(p + 1);
        }
        loop {
            let after_elem = self.scan_prompt_elem(b, p, depth + 1, schema_ok, first_text)?;
            p = skip_ws(b, after_elem);
            if p >= b.len() {
                return None;
            }
            if b[p] == b']' {
                if !first_text.present {
                    *schema_ok = false;
                }
                return Some(p + 1);
            }
            if b[p] != b',' {
                return None;
            }
            p += 1;
        }
    }

    fn scan_prompt_params(
        &mut self,
        b: &[u8],
        start: usize,
        depth: usize,
        schema_ok: &mut bool,
        sess_out: &mut StrSpan,
        first_text_out: &mut StrSpan,
    ) -> Option<usize> {
        let s = skip_ws(b, start);
        if s >= b.len() {
            return None;
        }
        if b[s] != b'{' {
            *schema_ok = false;
            return self.scan_val(b, s, depth);
        }
        if depth >= MAX_DEPTH {
            return None;
        }
        let mut p = skip_ws(b, s + 1);
        if p < b.len() && b[p] == b'}' {
            *schema_ok = false;
            return Some(p + 1);
        }
        let key_base = self.keys.len();
        let mut seen_sess = false;
        let mut seen_prompt = false;
        loop {
            p = skip_ws(b, p);
            let (kspan, after_k) = self.scan_string(b, p)?;
            if !self.record_unique_key(b, kspan, key_base) {
                return None;
            }
            let colon = skip_ws(b, after_k);
            if colon >= b.len() || b[colon] != b':' {
                return None;
            }
            let vs = skip_ws(b, colon + 1);
            if vs >= b.len() {
                return None;
            }
            let kbytes = kspan.as_bytes(b, &self.arena);
            let ve = if kbytes == b"sessionId" {
                seen_sess = true;
                if b[vs] == b'"' {
                    let (vspan, end_s) = self.scan_string(b, vs)?;
                    *sess_out = vspan;
                    end_s
                } else {
                    *schema_ok = false;
                    self.scan_val(b, vs, depth + 1)?
                }
            } else if kbytes == b"prompt" {
                seen_prompt = true;
                self.scan_prompt_array(b, vs, depth + 1, schema_ok, first_text_out)?
            } else {
                self.scan_val(b, vs, depth + 1)?
            };
            p = skip_ws(b, ve);
            if p >= b.len() {
                return None;
            }
            if b[p] == b'}' {
                self.keys.truncate(key_base);
                if !seen_sess || !seen_prompt || !sess_out.present || !first_text_out.present {
                    *schema_ok = false;
                }
                return Some(p + 1);
            }
            if b[p] != b',' {
                return None;
            }
            p += 1;
        }
    }
}

#[inline]
fn write_rpc_error(out: &mut Vec<u8>, id: Option<u64>, code: i32, msg: &[u8]) {
    out.extend_from_slice(b"{\"jsonrpc\":\"2.0\",\"id\":");
    if let Some(v) = id {
        push_u64_ascii(out, v);
    } else {
        out.extend_from_slice(b"null");
    }
    out.extend_from_slice(b",\"error\":{\"code\":");
    match code {
        -32700 => out.extend_from_slice(b"-32700"),
        -32600 => out.extend_from_slice(b"-32600"),
        -32601 => out.extend_from_slice(b"-32601"),
        -32602 => out.extend_from_slice(b"-32602"),
        _ => out.extend_from_slice(b"-32603"),
    }
    out.extend_from_slice(b",\"message\":\"");
    out.extend_from_slice(msg);
    out.extend_from_slice(b"\"}}\n");
}

fn handle_frame(raw_line: &[u8], state: &mut ParserState, out: &mut Vec<u8>) {
    let b = trim_bom_ws(raw_line);
    if b.is_empty() {
        return;
    }
    state.reset();

    if b[0] != b'{' {
        match state.scan_val(b, 0, 0) {
            Some(end_i) if skip_ws(b, end_i) == b.len() => {
                write_rpc_error(out, None, -32600, b"JSON-RPC 2.0 frame must be a JSON object");
            }
            _ => {
                write_rpc_error(out, None, -32700, b"malformed RFC 8259 JSON or nesting depth > 64");
            }
        }
        return;
    }

    let mut p = skip_ws(b, 1);
    if p < b.len() && b[p] == b'}' {
        if skip_ws(b, p + 1) != b.len() {
            write_rpc_error(out, None, -32700, b"malformed RFC 8259 JSON or nesting depth > 64");
        } else {
            write_rpc_error(out, None, -32600, b"missing or invalid jsonrpc 2.0 field");
        }
        return;
    }

    let key_base = 0usize;
    let mut jsonrpc_ok = false;
    let mut has_id_key = false;
    let mut id_val: Option<u64> = None;
    let mut has_method_key = false;
    let mut method_kind = MethodKind::Unset;
    let mut method_span = StrSpan::default();
    let mut has_params_key = false;
    let mut params_schema_ok = true;
    let mut deferred_params_start: Option<usize> = None;
    let mut has_result_key = false;
    let mut has_error_key = false;
    let mut sess_span = StrSpan::default();
    let mut first_text_span = StrSpan::default();

    loop {
        p = skip_ws(b, p);
        let Some((kspan, after_k)) = state.scan_string(b, p) else {
            write_rpc_error(out, None, -32700, b"malformed RFC 8259 JSON or nesting depth > 64");
            return;
        };
        if !state.record_unique_key(b, kspan, key_base) {
            write_rpc_error(out, None, -32700, b"duplicate object key in JSON");
            return;
        }
        let colon = skip_ws(b, after_k);
        if colon >= b.len() || b[colon] != b':' {
            write_rpc_error(out, None, -32700, b"malformed RFC 8259 JSON or nesting depth > 64");
            return;
        }
        let vs = skip_ws(b, colon + 1);
        if vs >= b.len() {
            write_rpc_error(out, None, -32700, b"malformed RFC 8259 JSON or nesting depth > 64");
            return;
        }

        let kbytes = kspan.as_bytes(b, &state.arena);
        let ve_opt = match kbytes {
            b"jsonrpc" => {
                if b[vs] == b'"' {
                    state.scan_string(b, vs).map(|(vspan, end_s)| {
                        jsonrpc_ok = vspan.as_bytes(b, &state.arena) == b"2.0";
                        end_s
                    })
                } else {
                    state.scan_val(b, vs, 1)
                }
            }
            b"id" => {
                has_id_key = true;
                state.scan_val(b, vs, 1).map(|end_v| {
                    id_val = parse_u64_span(b, vs, end_v);
                    end_v
                })
            }
            b"method" => {
                has_method_key = true;
                if b[vs] == b'"' {
                    state.scan_string(b, vs).map(|(vspan, end_s)| {
                        method_span = vspan;
                        method_kind = classify_method_bytes(vspan.as_bytes(b, &state.arena));
                        end_s
                    })
                } else {
                    method_kind = MethodKind::InvalidType;
                    state.scan_val(b, vs, 1)
                }
            }
            b"params" => {
                has_params_key = true;
                match method_kind {
                    MethodKind::SessionPrompt => state.scan_prompt_params(
                        b,
                        vs,
                        1,
                        &mut params_schema_ok,
                        &mut sess_span,
                        &mut first_text_span,
                    ),
                    MethodKind::SessionNew => {
                        state.scan_session_new_params(b, vs, 1, &mut params_schema_ok)
                    }
                    MethodKind::Initialize => {
                        state.scan_init_params(b, vs, 1, &mut params_schema_ok)
                    }
                    MethodKind::Unset => {
                        deferred_params_start = Some(vs);
                        state.scan_val(b, vs, 1)
                    }
                    _ => state.scan_val(b, vs, 1),
                }
            }
            b"result" => {
                has_result_key = true;
                state.scan_val(b, vs, 1)
            }
            b"error" => {
                has_error_key = true;
                state.scan_val(b, vs, 1)
            }
            _ => state.scan_val(b, vs, 1),
        };

        let Some(ve) = ve_opt else {
            write_rpc_error(out, None, -32700, b"malformed RFC 8259 JSON or nesting depth > 64");
            return;
        };
        p = skip_ws(b, ve);
        if p >= b.len() {
            write_rpc_error(out, None, -32700, b"malformed RFC 8259 JSON or nesting depth > 64");
            return;
        }
        if b[p] == b'}' {
            if skip_ws(b, p + 1) != b.len() {
                write_rpc_error(out, None, -32700, b"malformed RFC 8259 JSON or nesting depth > 64");
                return;
            }
            break;
        }
        if b[p] != b',' {
            write_rpc_error(out, None, -32700, b"malformed RFC 8259 JSON or nesting depth > 64");
            return;
        }
        p += 1;
    }

    // Ignore incoming JSON-RPC 2.0 response frames (`result` or `error` without `method`).
    if !has_method_key && (has_result_key || has_error_key) && jsonrpc_ok {
        return;
    }

    if has_id_key && id_val.is_none() {
        write_rpc_error(out, None, -32600, b"id must be a u64 integer");
        return;
    }
    if !jsonrpc_ok {
        write_rpc_error(out, id_val, -32600, b"missing or invalid jsonrpc 2.0 field");
        return;
    }
    if !has_method_key || method_kind == MethodKind::InvalidType {
        write_rpc_error(out, id_val, -32600, b"missing or non-string method field");
        return;
    }

    // Handle out-of-order frames where `"params"` preceded `"method"`.
    if let Some(ps) = deferred_params_start {
        state.keys.clear();
        match method_kind {
            MethodKind::SessionPrompt => {
                let _ = state.scan_prompt_params(
                    b,
                    ps,
                    1,
                    &mut params_schema_ok,
                    &mut sess_span,
                    &mut first_text_span,
                );
            }
            MethodKind::SessionNew => {
                let _ = state.scan_session_new_params(b, ps, 1, &mut params_schema_ok);
            }
            MethodKind::Initialize => {
                let _ = state.scan_init_params(b, ps, 1, &mut params_schema_ok);
            }
            _ => {}
        }
    }

    match method_kind {
        MethodKind::SessionPrompt => {
            let Some(req_id) = id_val else {
                return;
            };
            if !has_params_key || !params_schema_ok {
                write_rpc_error(out, Some(req_id), -32602, b"invalid or missing session/prompt params");
                return;
            }
            out.reserve(256 + (sess_span.len as usize) + (first_text_span.len as usize));
            out.extend_from_slice(
                b"{\"jsonrpc\":\"2.0\",\"method\":\"session/update\",\"params\":{\"sessionId\":\"",
            );
            push_span_json_interior(b, &state.arena, sess_span, out);
            out.extend_from_slice(
                b"\",\"update\":{\"sessionUpdate\":\"agent_message_chunk\",\"content\":{\"type\":\"text\",\"text\":\"echo(rust): ",
            );
            push_span_json_interior(b, &state.arena, first_text_span, out);
            out.extend_from_slice(b"\"}}}}\n{\"jsonrpc\":\"2.0\",\"id\":");
            push_u64_ascii(out, req_id);
            out.extend_from_slice(b",\"result\":{\"stopReason\":\"end_turn\"}}\n");
        }
        MethodKind::SessionNew => {
            let Some(req_id) = id_val else {
                return;
            };
            if !has_params_key || !params_schema_ok {
                write_rpc_error(out, Some(req_id), -32602, b"invalid or missing session/new params");
                return;
            }
            out.extend_from_slice(b"{\"jsonrpc\":\"2.0\",\"id\":");
            push_u64_ascii(out, req_id);
            out.extend_from_slice(b",\"result\":{\"sessionId\":\"sess_rust_01\"}}\n");
        }
        MethodKind::Initialize => {
            let Some(req_id) = id_val else {
                return;
            };
            if !has_params_key || !params_schema_ok {
                write_rpc_error(out, Some(req_id), -32602, b"invalid or missing initialize params");
                return;
            }
            out.extend_from_slice(b"{\"jsonrpc\":\"2.0\",\"id\":");
            push_u64_ascii(out, req_id);
            out.extend_from_slice(
                b",\"result\":{\"protocolVersion\":1,\"agentCapabilities\":{\"loadSession\":false,\"promptCapabilities\":{\"image\":false,\"embeddedContext\":false}},\"agentInfo\":{\"name\":\"rust-stdlib-echo\",\"version\":\"0.2.2\"}}}\n",
            );
        }
        MethodKind::SessionCancel => {
            if let Some(req_id) = id_val {
                write_rpc_error(
                    out,
                    Some(req_id),
                    -32600,
                    b"session/cancel must be a notification without id",
                );
            }
        }
        MethodKind::Unknown => {
            if let Some(req_id) = id_val {
                out.extend_from_slice(b"{\"jsonrpc\":\"2.0\",\"id\":");
                push_u64_ascii(out, req_id);
                out.extend_from_slice(b",\"error\":{\"code\":-32601,\"message\":\"unsupported method: ");
                push_span_json_interior(b, &state.arena, method_span, out);
                out.extend_from_slice(b"\"}}\n");
            }
        }
        MethodKind::Unset | MethodKind::InvalidType => {}
    }
}

#[inline]
fn flush_out(writer: &mut impl Write, out: &mut Vec<u8>) -> io::Result<()> {
    if !out.is_empty() {
        writer.write_all(out)?;
        writer.flush()?;
        out.clear();
    }
    Ok(())
}

fn main() {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut reader = stdin.lock();
    let mut writer = stdout.lock();

    let mut chunk = vec![0u8; IO_BUF_CAP];
    let mut pending: Vec<u8> = Vec::new();
    let mut out: Vec<u8> = Vec::with_capacity(IO_BUF_CAP);
    let mut state = ParserState::new();
    let mut scan_from = 0usize;

    loop {
        let n = match reader.read(&mut chunk) {
            Ok(0) => {
                if !pending.is_empty() {
                    if pending.len() <= MAX_FRAME_BYTES {
                        handle_frame(&pending, &mut state, &mut out);
                        let _ = flush_out(&mut writer, &mut out);
                    }
                    pending.clear();
                }
                break;
            }
            Ok(n) => n,
            Err(ref e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        };

        let read_view = &chunk[..n];
        if pending.is_empty() {
            let mut line_start = 0usize;
            while let Some(rel_nl) = read_view[line_start..].iter().position(|&c| c == b'\n') {
                let nl = line_start + rel_nl;
                if nl - line_start > MAX_FRAME_BYTES {
                    let _ = flush_out(&mut writer, &mut out);
                    return;
                }
                handle_frame(&read_view[line_start..nl], &mut state, &mut out);
                if out.len() >= FLUSH_WATERMARK && flush_out(&mut writer, &mut out).is_err() {
                    return;
                }
                line_start = nl + 1;
            }
            if flush_out(&mut writer, &mut out).is_err() {
                return;
            }
            if line_start < n {
                let rem = n - line_start;
                if rem > MAX_FRAME_BYTES {
                    return;
                }
                pending.extend_from_slice(&read_view[line_start..n]);
                scan_from = rem;
            }
        } else {
            pending.extend_from_slice(read_view);
            let vlen = pending.len();
            let mut line_start = 0usize;
            let mut search_at = scan_from;
            while let Some(rel_nl) = pending[search_at..].iter().position(|&c| c == b'\n') {
                let nl = search_at + rel_nl;
                if nl - line_start > MAX_FRAME_BYTES {
                    let _ = flush_out(&mut writer, &mut out);
                    return;
                }
                handle_frame(&pending[line_start..nl], &mut state, &mut out);
                if out.len() >= FLUSH_WATERMARK && flush_out(&mut writer, &mut out).is_err() {
                    return;
                }
                line_start = nl + 1;
                search_at = line_start;
            }
            if flush_out(&mut writer, &mut out).is_err() {
                return;
            }
            if line_start == vlen {
                pending.clear();
                scan_from = 0;
            } else if line_start > 0 {
                let rem = vlen - line_start;
                if rem > MAX_FRAME_BYTES {
                    return;
                }
                pending.drain(..line_start);
                scan_from = rem;
            } else {
                scan_from = vlen;
                if scan_from > MAX_FRAME_BYTES {
                    return;
                }
            }
        }
    }
}
