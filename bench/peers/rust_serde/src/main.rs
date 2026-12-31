#![forbid(unsafe_code)]

use serde::de::{self, DeserializeSeed, MapAccess, SeqAccess, Visitor};
use std::collections::HashSet;
use std::fmt;
use std::io::{self, Read, Write};

const MAX_DEPTH: usize = 64;
const MAX_OBJECT_KEYS: usize = 256;
const MAX_FRAME_BYTES: usize = 1024 * 1024;
const IO_BUF: usize = 65536;

struct StrictVal {
    depth: usize,
}

impl<'de> DeserializeSeed<'de> for StrictVal {
    type Value = ();
    fn deserialize<D: de::Deserializer<'de>>(self, d: D) -> Result<(), D::Error> {
        d.deserialize_any(StrictValVisitor { depth: self.depth })
    }
}

struct StrictValVisitor {
    depth: usize,
}

impl<'de> Visitor<'de> for StrictValVisitor {
    type Value = ();
    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("valid JSON value")
    }
    fn visit_bool<E>(self, _: bool) -> Result<(), E> { Ok(()) }
    fn visit_i64<E>(self, _: i64) -> Result<(), E> { Ok(()) }
    fn visit_u64<E>(self, _: u64) -> Result<(), E> { Ok(()) }
    fn visit_f64<E>(self, _: f64) -> Result<(), E> { Ok(()) }
    fn visit_str<E>(self, _: &str) -> Result<(), E> { Ok(()) }
    fn visit_unit<E>(self) -> Result<(), E> { Ok(()) }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<(), A::Error> {
        let next = self.depth + 1;
        if next > MAX_DEPTH {
            return Err(de::Error::custom("depth > 64"));
        }
        while seq.next_element_seed(StrictVal { depth: next })?.is_some() {}
        Ok(())
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<(), A::Error> {
        let next = self.depth + 1;
        if next > MAX_DEPTH {
            return Err(de::Error::custom("depth > 64"));
        }
        let mut small: Vec<String> = Vec::new();
        let mut large: Option<HashSet<String>> = None;
        let mut count = 0usize;
        while let Some(k) = map.next_key::<String>()? {
            count += 1;
            if count > MAX_OBJECT_KEYS {
                return Err(de::Error::custom("object keys > 256"));
            }
            if let Some(set) = large.as_mut() {
                if !set.insert(k) {
                    return Err(de::Error::custom("duplicate key"));
                }
            } else if small.iter().any(|p| p == &k) {
                return Err(de::Error::custom("duplicate key"));
            } else if small.len() >= 16 {
                let mut set: HashSet<String> = small.drain(..).collect();
                set.insert(k);
                large = Some(set);
            } else {
                small.push(k);
            }
            map.next_value_seed(StrictVal { depth: next })?;
        }
        Ok(())
    }
}

#[derive(Default)]
struct RootFrame {
    is_object: bool,
    jsonrpc_ok: bool,
    has_method: bool,
    method_valid: bool,
    method: String,
    has_id: bool,
    id_u64: Option<u64>,
    has_result_or_error: bool,
    has_params: bool,
    params_is_object: bool,
    // Sticky shape flags for ACP v1 params
    init_proto_ok: bool,
    init_bad: bool,
    new_cwd: Option<String>,
    new_bad: bool,
    prompt_sess: Option<String>,
    prompt_first_text: Option<String>,
    prompt_bad: bool,
}

struct IdVal(Option<u64>);

impl<'de> de::Deserialize<'de> for IdVal {
    fn deserialize<D: de::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = IdVal;
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result { f.write_str("id") }
            fn visit_u64<E>(self, v: u64) -> Result<IdVal, E> { Ok(IdVal(Some(v))) }
            fn visit_i64<E>(self, _: i64) -> Result<IdVal, E> { Ok(IdVal(None)) }
            fn visit_f64<E>(self, _: f64) -> Result<IdVal, E> { Ok(IdVal(None)) }
            fn visit_bool<E>(self, _: bool) -> Result<IdVal, E> { Ok(IdVal(None)) }
            fn visit_str<E>(self, _: &str) -> Result<IdVal, E> { Ok(IdVal(None)) }
            fn visit_unit<E>(self) -> Result<IdVal, E> { Ok(IdVal(None)) }
            fn visit_seq<A: SeqAccess<'de>>(self, mut s: A) -> Result<IdVal, A::Error> {
                if 2 > MAX_DEPTH { return Err(de::Error::custom("depth")); }
                while s.next_element_seed(StrictVal { depth: 2 })?.is_some() {}
                Ok(IdVal(None))
            }
            fn visit_map<A: MapAccess<'de>>(self, m: A) -> Result<IdVal, A::Error> {
                StrictValVisitor { depth: 1 }.visit_map(m)?;
                Ok(IdVal(None))
            }
        }
        d.deserialize_any(V)
    }
}

struct ParamsSeed<'a>(&'a mut RootFrame);

impl<'de, 'a> DeserializeSeed<'de> for ParamsSeed<'a> {
    type Value = ();
    fn deserialize<D: de::Deserializer<'de>>(self, d: D) -> Result<(), D::Error> {
        struct V<'a>(&'a mut RootFrame);
        impl<'de, 'a> Visitor<'de> for V<'a> {
            type Value = ();
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result { f.write_str("params") }
            fn visit_bool<E>(self, _: bool) -> Result<(), E> { Ok(()) }
            fn visit_i64<E>(self, _: i64) -> Result<(), E> { Ok(()) }
            fn visit_u64<E>(self, _: u64) -> Result<(), E> { Ok(()) }
            fn visit_f64<E>(self, _: f64) -> Result<(), E> { Ok(()) }
            fn visit_str<E>(self, _: &str) -> Result<(), E> { Ok(()) }
            fn visit_unit<E>(self) -> Result<(), E> { Ok(()) }
            fn visit_seq<A: SeqAccess<'de>>(self, mut s: A) -> Result<(), A::Error> {
                while s.next_element_seed(StrictVal { depth: 2 })?.is_some() {}
                Ok(())
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<(), A::Error> {
                self.0.params_is_object = true;
                let mut seen: Vec<String> = Vec::new();
                let mut seen_big: Option<HashSet<String>> = None;
                let mut count = 0usize;
                while let Some(k) = map.next_key::<String>()? {
                    count += 1;
                    if count > MAX_OBJECT_KEYS {
                        return Err(de::Error::custom("object keys > 256"));
                    }
                    if let Some(set) = seen_big.as_mut() {
                        if !set.insert(k.clone()) { return Err(de::Error::custom("dup")); }
                    } else if seen.iter().any(|p| p == &k) {
                        return Err(de::Error::custom("dup"));
                    } else if seen.len() >= 16 {
                        let mut set: HashSet<String> = seen.drain(..).collect();
                        set.insert(k.clone());
                        seen_big = Some(set);
                    } else {
                        seen.push(k.clone());
                    }
                    match k.as_str() {
                        "protocolVersion" => {
                            let v = map.next_value::<IdVal>()?;
                            if v.0.is_some() { self.0.init_proto_ok = true; } else { self.0.init_bad = true; }
                        }
                        "cwd" => {
                            struct StrOrOther(Option<String>);
                            impl<'de> de::Deserialize<'de> for StrOrOther {
                                fn deserialize<D: de::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
                                    struct SV;
                                    impl<'de> Visitor<'de> for SV {
                                        type Value = StrOrOther;
                                        fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result { f.write_str("str") }
                                        fn visit_str<E>(self, v: &str) -> Result<StrOrOther, E> { Ok(StrOrOther(Some(v.to_owned()))) }
                                        fn visit_string<E>(self, v: String) -> Result<StrOrOther, E> { Ok(StrOrOther(Some(v))) }
                                        fn visit_bool<E>(self, _: bool) -> Result<StrOrOther, E> { Ok(StrOrOther(None)) }
                                        fn visit_i64<E>(self, _: i64) -> Result<StrOrOther, E> { Ok(StrOrOther(None)) }
                                        fn visit_u64<E>(self, _: u64) -> Result<StrOrOther, E> { Ok(StrOrOther(None)) }
                                        fn visit_f64<E>(self, _: f64) -> Result<StrOrOther, E> { Ok(StrOrOther(None)) }
                                        fn visit_unit<E>(self) -> Result<StrOrOther, E> { Ok(StrOrOther(None)) }
                                        fn visit_seq<A: SeqAccess<'de>>(self, s: A) -> Result<StrOrOther, A::Error> {
                                            StrictValVisitor { depth: 2 }.visit_seq(s)?; Ok(StrOrOther(None))
                                        }
                                        fn visit_map<A: MapAccess<'de>>(self, m: A) -> Result<StrOrOther, A::Error> {
                                            StrictValVisitor { depth: 2 }.visit_map(m)?; Ok(StrOrOther(None))
                                        }
                                    }
                                    d.deserialize_any(SV)
                                }
                            }
                            match map.next_value::<StrOrOther>()?.0 {
                                Some(s) if !s.is_empty() => self.0.new_cwd = Some(s),
                                _ => self.0.new_bad = true,
                            }
                        }
                        "mcpServers" => {
                            struct ArrCheck(bool);
                            impl<'de> de::Deserialize<'de> for ArrCheck {
                                fn deserialize<D: de::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
                                    struct AV;
                                    impl<'de> Visitor<'de> for AV {
                                        type Value = ArrCheck;
                                        fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result { f.write_str("arr") }
                                        fn visit_seq<A: SeqAccess<'de>>(self, s: A) -> Result<ArrCheck, A::Error> {
                                            StrictValVisitor { depth: 2 }.visit_seq(s)?; Ok(ArrCheck(true))
                                        }
                                        fn visit_bool<E>(self, _: bool) -> Result<ArrCheck, E> { Ok(ArrCheck(false)) }
                                        fn visit_i64<E>(self, _: i64) -> Result<ArrCheck, E> { Ok(ArrCheck(false)) }
                                        fn visit_u64<E>(self, _: u64) -> Result<ArrCheck, E> { Ok(ArrCheck(false)) }
                                        fn visit_f64<E>(self, _: f64) -> Result<ArrCheck, E> { Ok(ArrCheck(false)) }
                                        fn visit_str<E>(self, _: &str) -> Result<ArrCheck, E> { Ok(ArrCheck(false)) }
                                        fn visit_unit<E>(self) -> Result<ArrCheck, E> { Ok(ArrCheck(false)) }
                                        fn visit_map<A: MapAccess<'de>>(self, m: A) -> Result<ArrCheck, A::Error> {
                                            StrictValVisitor { depth: 2 }.visit_map(m)?; Ok(ArrCheck(false))
                                        }
                                    }
                                    d.deserialize_any(AV)
                                }
                            }
                            if !map.next_value::<ArrCheck>()?.0 { self.0.new_bad = true; }
                        }
                        "sessionId" => {
                            struct StrCheck(Option<String>);
                            impl<'de> de::Deserialize<'de> for StrCheck {
                                fn deserialize<D: de::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
                                    struct SV;
                                    impl<'de> Visitor<'de> for SV {
                                        type Value = StrCheck;
                                        fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result { f.write_str("str") }
                                        fn visit_str<E>(self, v: &str) -> Result<StrCheck, E> { Ok(StrCheck(Some(v.to_owned()))) }
                                        fn visit_string<E>(self, v: String) -> Result<StrCheck, E> { Ok(StrCheck(Some(v))) }
                                        fn visit_bool<E>(self, _: bool) -> Result<StrCheck, E> { Ok(StrCheck(None)) }
                                        fn visit_i64<E>(self, _: i64) -> Result<StrCheck, E> { Ok(StrCheck(None)) }
                                        fn visit_u64<E>(self, _: u64) -> Result<StrCheck, E> { Ok(StrCheck(None)) }
                                        fn visit_f64<E>(self, _: f64) -> Result<StrCheck, E> { Ok(StrCheck(None)) }
                                        fn visit_unit<E>(self) -> Result<StrCheck, E> { Ok(StrCheck(None)) }
                                        fn visit_seq<A: SeqAccess<'de>>(self, s: A) -> Result<StrCheck, A::Error> {
                                            StrictValVisitor { depth: 2 }.visit_seq(s)?; Ok(StrCheck(None))
                                        }
                                        fn visit_map<A: MapAccess<'de>>(self, m: A) -> Result<StrCheck, A::Error> {
                                            StrictValVisitor { depth: 2 }.visit_map(m)?; Ok(StrCheck(None))
                                        }
                                    }
                                    d.deserialize_any(SV)
                                }
                            }
                            match map.next_value::<StrCheck>()?.0 {
                                Some(s) if !s.is_empty() => self.0.prompt_sess = Some(s),
                                _ => self.0.prompt_bad = true,
                            }
                        }
                        "prompt" => {
                            struct PromptArr { ok: bool, first_text: Option<String> }
                            struct BlockCheck { ok: bool, text: Option<String> }
                            impl<'de> de::Deserialize<'de> for BlockCheck {
                                fn deserialize<D: de::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
                                    struct BV;
                                    impl<'de> Visitor<'de> for BV {
                                        type Value = BlockCheck;
                                        fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result { f.write_str("block") }
                                        fn visit_map<A: MapAccess<'de>>(self, mut m: A) -> Result<BlockCheck, A::Error> {
                                            let mut seen: Vec<String> = Vec::new();
                                            let mut seen_big: Option<HashSet<String>> = None;
                                            let mut cnt = 0usize;
                                            let mut is_text = false;
                                            let mut text: Option<String> = None;
                                            let mut bad = false;
                                            while let Some(k) = m.next_key::<String>()? {
                                                cnt += 1;
                                                if cnt > MAX_OBJECT_KEYS { return Err(de::Error::custom("keys > 256")); }
                                                if let Some(set) = seen_big.as_mut() {
                                                    if !set.insert(k.clone()) { return Err(de::Error::custom("dup")); }
                                                } else if seen.iter().any(|p| p == &k) {
                                                    return Err(de::Error::custom("dup"));
                                                } else if seen.len() >= 16 {
                                                    let mut set: HashSet<String> = seen.drain(..).collect();
                                                    set.insert(k.clone());
                                                    seen_big = Some(set);
                                                } else {
                                                    seen.push(k.clone());
                                                }
                                                if k == "type" || k == "text" {
                                                    struct OptS(Option<String>);
                                                    impl<'de> de::Deserialize<'de> for OptS {
                                                        fn deserialize<D: de::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
                                                            struct S;
                                                            impl<'de> Visitor<'de> for S {
                                                                type Value = OptS;
                                                                fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result { f.write_str("s") }
                                                                fn visit_str<E>(self, v: &str) -> Result<OptS, E> { Ok(OptS(Some(v.to_owned()))) }
                                                                fn visit_string<E>(self, v: String) -> Result<OptS, E> { Ok(OptS(Some(v))) }
                                                                fn visit_bool<E>(self, _: bool) -> Result<OptS, E> { Ok(OptS(None)) }
                                                                fn visit_i64<E>(self, _: i64) -> Result<OptS, E> { Ok(OptS(None)) }
                                                                fn visit_u64<E>(self, _: u64) -> Result<OptS, E> { Ok(OptS(None)) }
                                                                fn visit_f64<E>(self, _: f64) -> Result<OptS, E> { Ok(OptS(None)) }
                                                                fn visit_unit<E>(self) -> Result<OptS, E> { Ok(OptS(None)) }
                                                                fn visit_seq<A: SeqAccess<'de>>(self, s: A) -> Result<OptS, A::Error> {
                                                                    StrictValVisitor { depth: 4 }.visit_seq(s)?; Ok(OptS(None))
                                                                }
                                                                fn visit_map<A: MapAccess<'de>>(self, m: A) -> Result<OptS, A::Error> {
                                                                    StrictValVisitor { depth: 4 }.visit_map(m)?; Ok(OptS(None))
                                                                }
                                                            }
                                                            d.deserialize_any(S)
                                                        }
                                                    }
                                                    let v = m.next_value::<OptS>()?.0;
                                                    if k == "type" {
                                                        if v.as_deref() == Some("text") { is_text = true; } else { bad = true; }
                                                    } else if let Some(s) = v {
                                                        text = Some(s);
                                                    } else {
                                                        bad = true;
                                                    }
                                                } else {
                                                    m.next_value_seed(StrictVal { depth: 4 })?;
                                                }
                                            }
                                            Ok(BlockCheck { ok: !bad && is_text && text.is_some(), text })
                                        }
                                        fn visit_bool<E>(self, _: bool) -> Result<BlockCheck, E> { Ok(BlockCheck { ok: false, text: None }) }
                                        fn visit_i64<E>(self, _: i64) -> Result<BlockCheck, E> { Ok(BlockCheck { ok: false, text: None }) }
                                        fn visit_u64<E>(self, _: u64) -> Result<BlockCheck, E> { Ok(BlockCheck { ok: false, text: None }) }
                                        fn visit_f64<E>(self, _: f64) -> Result<BlockCheck, E> { Ok(BlockCheck { ok: false, text: None }) }
                                        fn visit_str<E>(self, _: &str) -> Result<BlockCheck, E> { Ok(BlockCheck { ok: false, text: None }) }
                                        fn visit_unit<E>(self) -> Result<BlockCheck, E> { Ok(BlockCheck { ok: false, text: None }) }
                                        fn visit_seq<A: SeqAccess<'de>>(self, s: A) -> Result<BlockCheck, A::Error> {
                                            StrictValVisitor { depth: 3 }.visit_seq(s)?; Ok(BlockCheck { ok: false, text: None })
                                        }
                                    }
                                    d.deserialize_any(BV)
                                }
                            }
                            impl<'de> de::Deserialize<'de> for PromptArr {
                                fn deserialize<D: de::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
                                    struct PV;
                                    impl<'de> Visitor<'de> for PV {
                                        type Value = PromptArr;
                                        fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result { f.write_str("prompt") }
                                        fn visit_seq<A: SeqAccess<'de>>(self, mut s: A) -> Result<PromptArr, A::Error> {
                                            let mut ok = true;
                                            let mut first_text = None;
                                            let mut n = 0usize;
                                            while let Some(b) = s.next_element::<BlockCheck>()? {
                                                n += 1;
                                                if !b.ok { ok = false; }
                                                if first_text.is_none() { first_text = b.text; }
                                            }
                                            Ok(PromptArr { ok: ok && n > 0, first_text })
                                        }
                                        fn visit_bool<E>(self, _: bool) -> Result<PromptArr, E> { Ok(PromptArr { ok: false, first_text: None }) }
                                        fn visit_i64<E>(self, _: i64) -> Result<PromptArr, E> { Ok(PromptArr { ok: false, first_text: None }) }
                                        fn visit_u64<E>(self, _: u64) -> Result<PromptArr, E> { Ok(PromptArr { ok: false, first_text: None }) }
                                        fn visit_f64<E>(self, _: f64) -> Result<PromptArr, E> { Ok(PromptArr { ok: false, first_text: None }) }
                                        fn visit_str<E>(self, _: &str) -> Result<PromptArr, E> { Ok(PromptArr { ok: false, first_text: None }) }
                                        fn visit_unit<E>(self) -> Result<PromptArr, E> { Ok(PromptArr { ok: false, first_text: None }) }
                                        fn visit_map<A: MapAccess<'de>>(self, m: A) -> Result<PromptArr, A::Error> {
                                            StrictValVisitor { depth: 2 }.visit_map(m)?; Ok(PromptArr { ok: false, first_text: None })
                                        }
                                    }
                                    d.deserialize_any(PV)
                                }
                            }
                            let pa = map.next_value::<PromptArr>()?;
                            if pa.ok { self.0.prompt_first_text = pa.first_text; } else { self.0.prompt_bad = true; }
                        }
                        _ => {
                            map.next_value_seed(StrictVal { depth: 2 })?;
                        }
                    }
                }
                Ok(())
            }
        }
        d.deserialize_any(V(self.0))
    }
}

fn parse_frame(s: &str) -> Result<RootFrame, ()> {
    let mut de = serde_json::Deserializer::from_str(s);
    let mut frame = RootFrame::default();
    struct RootSeed<'a>(&'a mut RootFrame);
    impl<'de, 'a> DeserializeSeed<'de> for RootSeed<'a> {
        type Value = ();
        fn deserialize<D: de::Deserializer<'de>>(self, d: D) -> Result<(), D::Error> {
            struct RV<'a>(&'a mut RootFrame);
            impl<'de, 'a> Visitor<'de> for RV<'a> {
                type Value = ();
                fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result { f.write_str("root") }
                fn visit_bool<E>(self, _: bool) -> Result<(), E> { Ok(()) }
                fn visit_i64<E>(self, _: i64) -> Result<(), E> { Ok(()) }
                fn visit_u64<E>(self, _: u64) -> Result<(), E> { Ok(()) }
                fn visit_f64<E>(self, _: f64) -> Result<(), E> { Ok(()) }
                fn visit_str<E>(self, _: &str) -> Result<(), E> { Ok(()) }
                fn visit_unit<E>(self) -> Result<(), E> { Ok(()) }
                fn visit_seq<A: SeqAccess<'de>>(self, s: A) -> Result<(), A::Error> {
                    StrictValVisitor { depth: 0 }.visit_seq(s)
                }
                fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<(), A::Error> {
                    self.0.is_object = true;
                    let mut seen: Vec<String> = Vec::new();
                    let mut seen_big: Option<HashSet<String>> = None;
                    let mut cnt = 0usize;
                    while let Some(k) = map.next_key::<String>()? {
                        cnt += 1;
                        if cnt > MAX_OBJECT_KEYS { return Err(de::Error::custom("keys > 256")); }
                        if let Some(set) = seen_big.as_mut() {
                            if !set.insert(k.clone()) { return Err(de::Error::custom("dup")); }
                        } else if seen.iter().any(|p| p == &k) {
                            return Err(de::Error::custom("dup"));
                        } else if seen.len() >= 16 {
                            let mut set: HashSet<String> = seen.drain(..).collect();
                            set.insert(k.clone());
                            seen_big = Some(set);
                        } else {
                            seen.push(k.clone());
                        }
                        match k.as_str() {
                            "jsonrpc" => {
                                let v: serde_json::Value = map.next_value()?;
                                if v.as_str() == Some("2.0") { self.0.jsonrpc_ok = true; }
                            }
                            "method" => {
                                self.0.has_method = true;
                                let v: serde_json::Value = map.next_value()?;
                                if let Some(ms) = v.as_str() {
                                    self.0.method_valid = true;
                                    self.0.method = ms.to_owned();
                                }
                            }
                            "id" => {
                                self.0.has_id = true;
                                self.0.id_u64 = map.next_value::<IdVal>()?.0;
                            }
                            "result" | "error" => {
                                self.0.has_result_or_error = true;
                                map.next_value_seed(StrictVal { depth: 1 })?;
                            }
                            "params" => {
                                self.0.has_params = true;
                                map.next_value_seed(ParamsSeed(self.0))?;
                            }
                            _ => {
                                map.next_value_seed(StrictVal { depth: 1 })?;
                            }
                        }
                    }
                    Ok(())
                }
            }
            d.deserialize_any(RV(self.0))
        }
    }
    RootSeed(&mut frame).deserialize(&mut de).map_err(|_| ())?;
    de.end().map_err(|_| ())?;
    Ok(frame)
}

fn has_negative_zero_id(s: &str) -> bool {
    let b = s.as_bytes();
    let mut i = 0;
    while i + 5 < b.len() {
        if b[i] == b'"' && b[i + 1] == b'i' && b[i + 2] == b'd' && b[i + 3] == b'"' {
            let mut j = i + 4;
            while j < b.len() && matches!(b[j], b' ' | b'\t' | b'\r' | b'\n') { j += 1; }
            if j < b.len() && b[j] == b':' {
                j += 1;
                while j < b.len() && matches!(b[j], b' ' | b'\t' | b'\r' | b'\n') { j += 1; }
                if j + 1 < b.len() && b[j] == b'-' && b[j + 1] == b'0' {
                    return true;
                }
            }
        }
        i += 1;
    }
    false
}

fn handle_line(raw: &[u8], out: &mut Vec<u8>) {
    let s = match std::str::from_utf8(raw) {
        Ok(v) => v.strip_prefix('\u{FEFF}').unwrap_or(v).trim_matches(|c: char| matches!(c, ' ' | '\t' | '\r' | '\n')),
        Err(_) => {
            out.extend_from_slice(b"{\"jsonrpc\":\"2.0\",\"id\":null,\"error\":{\"code\":-32700,\"message\":\"invalid UTF-8\"}}\n");
            return;
        }
    };
    if s.is_empty() { return; }
    let f = match parse_frame(s) {
        Ok(v) => v,
        Err(()) => {
            out.extend_from_slice(b"{\"jsonrpc\":\"2.0\",\"id\":null,\"error\":{\"code\":-32700,\"message\":\"parse error\"}}\n");
            return;
        }
    };
    if !f.is_object {
        out.extend_from_slice(b"{\"jsonrpc\":\"2.0\",\"id\":null,\"error\":{\"code\":-32600,\"message\":\"invalid request\"}}\n");
        return;
    }
    if !f.has_method && f.has_result_or_error && f.jsonrpc_ok {
        return;
    }
    let id_val = if f.has_id {
        if f.id_u64.is_none() || has_negative_zero_id(s) {
            out.extend_from_slice(b"{\"jsonrpc\":\"2.0\",\"id\":null,\"error\":{\"code\":-32600,\"message\":\"invalid id\"}}\n");
            return;
        }
        f.id_u64
    } else {
        None
    };
    if !f.jsonrpc_ok || !f.has_method || !f.method_valid || f.method.is_empty() {
        let id_str = id_val.map(|v| v.to_string()).unwrap_or_else(|| "null".into());
        let _ = write!(out, "{{\"jsonrpc\":\"2.0\",\"id\":{},\"error\":{{\"code\":-32600,\"message\":\"invalid request\"}}}}\n", id_str);
        return;
    }
    match f.method.as_str() {
        "session/cancel" => {
            if let Some(id) = id_val {
                let _ = write!(out, "{{\"jsonrpc\":\"2.0\",\"id\":{},\"error\":{{\"code\":-32600,\"message\":\"cancel must be notification\"}}}}\n", id);
            }
        }
        "initialize" => {
            let Some(id) = id_val else { return; };
            if !f.has_params || !f.params_is_object || !f.init_proto_ok || f.init_bad {
                let _ = write!(out, "{{\"jsonrpc\":\"2.0\",\"id\":{},\"error\":{{\"code\":-32602,\"message\":\"invalid params\"}}}}\n", id);
                return;
            }
            let _ = write!(out, "{{\"jsonrpc\":\"2.0\",\"id\":{},\"result\":{{\"protocolVersion\":1,\"agentCapabilities\":{{\"loadSession\":false,\"promptCapabilities\":{{\"image\":false,\"embeddedContext\":false}}}},\"agentInfo\":{{\"name\":\"echo-agent-rust-serde\",\"version\":\"0.2.2\"}}}}}}\n", id);
        }
        "session/new" => {
            let Some(id) = id_val else { return; };
            if !f.has_params || !f.params_is_object || f.new_cwd.is_none() || f.new_bad {
                let _ = write!(out, "{{\"jsonrpc\":\"2.0\",\"id\":{},\"error\":{{\"code\":-32602,\"message\":\"invalid params\"}}}}\n", id);
                return;
            }
            let _ = write!(out, "{{\"jsonrpc\":\"2.0\",\"id\":{},\"result\":{{\"sessionId\":\"sess_rust_serde\"}}}}\n", id);
        }
        "session/prompt" => {
            let Some(id) = id_val else { return; };
            if !f.has_params || !f.params_is_object || f.prompt_bad || f.prompt_sess.is_none() || f.prompt_first_text.is_none() {
                let _ = write!(out, "{{\"jsonrpc\":\"2.0\",\"id\":{},\"error\":{{\"code\":-32602,\"message\":\"invalid params\"}}}}\n", id);
                return;
            }
            let sess = serde_json::to_string(f.prompt_sess.as_ref().unwrap()).unwrap();
            let text = serde_json::to_string(&format!("echo: {}", f.prompt_first_text.as_ref().unwrap())).unwrap();
            let _ = write!(out, "{{\"jsonrpc\":\"2.0\",\"method\":\"session/update\",\"params\":{{\"sessionId\":{},\"update\":{{\"sessionUpdate\":\"agent_message_chunk\",\"content\":{{\"type\":\"text\",\"text\":{}}}}}}}}}\n", sess, text);
            let _ = write!(out, "{{\"jsonrpc\":\"2.0\",\"id\":{},\"result\":{{\"stopReason\":\"end_turn\"}}}}\n", id);
        }
        _ => {
            if let Some(id) = id_val {
                let _ = write!(out, "{{\"jsonrpc\":\"2.0\",\"id\":{},\"error\":{{\"code\":-32601,\"message\":\"method not found\"}}}}\n", id);
            }
        }
    }
}

fn main() -> io::Result<()> {
    let mut stdin = io::stdin().lock();
    let mut stdout = io::stdout().lock();
    let mut chunk = vec![0u8; IO_BUF];
    let mut pending: Vec<u8> = Vec::with_capacity(4096);
    let mut out: Vec<u8> = Vec::with_capacity(IO_BUF);
    loop {
        let n = stdin.read(&mut chunk)?;
        if n == 0 {
            if !pending.is_empty() {
                handle_line(&pending, &mut out);
                pending.clear();
            }
            if !out.is_empty() {
                stdout.write_all(&out)?;
                stdout.flush()?;
            }
            return Ok(());
        }
        let mut pos = 0usize;
        while pos < n {
            if let Some(rel) = chunk[pos..n].iter().position(|&b| b == b'\n') {
                let end = pos + rel;
                if pending.is_empty() {
                    if end - pos > MAX_FRAME_BYTES { return Ok(()); }
                    handle_line(&chunk[pos..end], &mut out);
                } else {
                    if pending.len() + (end - pos) > MAX_FRAME_BYTES { return Ok(()); }
                    pending.extend_from_slice(&chunk[pos..end]);
                    handle_line(&pending, &mut out);
                    pending.clear();
                }
                if out.len() >= 60 * 1024 {
                    stdout.write_all(&out)?;
                    out.clear();
                }
                pos = end + 1;
            } else {
                if pending.len() + (n - pos) > MAX_FRAME_BYTES { return Ok(()); }
                pending.extend_from_slice(&chunk[pos..n]);
                break;
            }
        }
        if !out.is_empty() {
            stdout.write_all(&out)?;
            stdout.flush()?;
            out.clear();
        }
    }
}
