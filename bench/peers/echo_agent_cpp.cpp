#include <cerrno>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#else
#include <unistd.h>
#endif

namespace {

constexpr size_t kIoBufCap = 65536;
constexpr size_t kFlushWatermark = 60 * 1024;
constexpr size_t kMaxFrameBytes = 1048576;
constexpr size_t kMaxDepth = 64;

inline bool is_json_ws(uint8_t c) noexcept {
    return c == ' ' || c == '\t' || c == '\n' || c == '\r';
}

inline size_t skip_ws(const uint8_t* b, size_t n, size_t i) noexcept {
    while (i < n && is_json_ws(b[i])) {
        ++i;
    }
    return i;
}

inline std::string_view trim_bom_ws(std::string_view s) noexcept {
    const auto* b = reinterpret_cast<const uint8_t*>(s.data());
    size_t len = s.size();
    if (len == 0) return s;
    if (b[0] > 0x20 && b[0] != 0xEF && b[len - 1] > 0x20) {
        return s;
    }
    size_t start = 0;
    while (start < len && is_json_ws(b[start])) {
        ++start;
    }
    if (start + 3 <= len && b[start] == 0xEF && b[start + 1] == 0xBB && b[start + 2] == 0xBF) {
        start += 3;
        while (start < len && is_json_ws(b[start])) {
            ++start;
        }
    }
    size_t end = len;
    while (end > start && is_json_ws(b[end - 1])) {
        --end;
    }
    return s.substr(start, end - start);
}

inline int hex_val(uint8_t c) noexcept {
    if (c >= '0' && c <= '9') return static_cast<int>(c - '0');
    if (c >= 'a' && c <= 'f') return static_cast<int>(c - 'a' + 10);
    if (c >= 'A' && c <= 'F') return static_cast<int>(c - 'A' + 10);
    return -1;
}

inline bool parse_hex4(const uint8_t* b, size_t n, size_t pos, uint32_t& out_cp) noexcept {
    if (pos + 4 > n) return false;
    int h0 = hex_val(b[pos]);
    int h1 = hex_val(b[pos + 1]);
    int h2 = hex_val(b[pos + 2]);
    int h3 = hex_val(b[pos + 3]);
    if ((h0 | h1 | h2 | h3) < 0) return false;
    out_cp = (static_cast<uint32_t>(h0) << 12) |
             (static_cast<uint32_t>(h1) << 8) |
             (static_cast<uint32_t>(h2) << 4) |
             static_cast<uint32_t>(h3);
    return true;
}

inline void push_utf8_scalar(std::string& out, uint32_t cp) {
    if (cp < 0x80) {
        out.push_back(static_cast<char>(cp));
    } else if (cp < 0x800) {
        out.push_back(static_cast<char>(0xC0 | (cp >> 6)));
        out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
    } else if (cp < 0x10000) {
        out.push_back(static_cast<char>(0xE0 | (cp >> 12)));
        out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
        out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
    } else {
        out.push_back(static_cast<char>(0xF0 | (cp >> 18)));
        out.push_back(static_cast<char>(0x80 | ((cp >> 12) & 0x3F)));
        out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
        out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
    }
}

inline size_t validate_utf8_seq(const uint8_t* b, size_t n, size_t i) noexcept {
    uint8_t b0 = b[i];
    if (b0 >= 0xC2 && b0 <= 0xDF) {
        if (i + 2 > n || (b[i + 1] & 0xC0) != 0x80) return 0;
        return 2;
    }
    if (b0 == 0xE0) {
        if (i + 3 > n || b[i + 1] < 0xA0 || b[i + 1] > 0xBF || (b[i + 2] & 0xC0) != 0x80) return 0;
        return 3;
    }
    if ((b0 >= 0xE1 && b0 <= 0xEC) || (b0 >= 0xEE && b0 <= 0xEF)) {
        if (i + 3 > n || (b[i + 1] & 0xC0) != 0x80 || (b[i + 2] & 0xC0) != 0x80) return 0;
        return 3;
    }
    if (b0 == 0xED) {
        if (i + 3 > n || b[i + 1] < 0x80 || b[i + 1] > 0x9F || (b[i + 2] & 0xC0) != 0x80) return 0;
        return 3;
    }
    if (b0 == 0xF0) {
        if (i + 4 > n || b[i + 1] < 0x90 || b[i + 1] > 0xBF ||
            (b[i + 2] & 0xC0) != 0x80 || (b[i + 3] & 0xC0) != 0x80) return 0;
        return 4;
    }
    if (b0 >= 0xF1 && b0 <= 0xF3) {
        if (i + 4 > n || (b[i + 1] & 0xC0) != 0x80 ||
            (b[i + 2] & 0xC0) != 0x80 || (b[i + 3] & 0xC0) != 0x80) return 0;
        return 4;
    }
    if (b0 == 0xF4) {
        if (i + 4 > n || b[i + 1] < 0x80 || b[i + 1] > 0x8F ||
            (b[i + 2] & 0xC0) != 0x80 || (b[i + 3] & 0xC0) != 0x80) return 0;
        return 4;
    }
    return 0;
}

struct StrSpan {
    bool present = false;
    bool from_arena = false;
    uint32_t offset = 0;
    uint32_t len = 0;
    bool has_escape = false;

    inline std::string_view view(const char* raw, const std::string& arena) const noexcept {
        return from_arena ? std::string_view(arena.data() + offset, len)
                          : std::string_view(raw + offset, len);
    }
};

enum class MethodKind : uint8_t {
    Unset,
    InvalidType,
    Initialize,
    SessionNew,
    SessionPrompt,
    SessionCancel,
    Unknown,
};

inline MethodKind classify_method_view(std::string_view m) noexcept {
    if (m == "session/prompt") return MethodKind::SessionPrompt;
    if (m == "session/new") return MethodKind::SessionNew;
    if (m == "initialize") return MethodKind::Initialize;
    if (m == "session/cancel") return MethodKind::SessionCancel;
    return MethodKind::Unknown;
}

inline std::optional<uint64_t> parse_u64_span(const uint8_t* b, size_t n, size_t start, size_t end) noexcept {
    if (start >= end || end > n) return std::nullopt;
    size_t len = end - start;
    if (len > 20 || (len > 1 && b[start] == '0')) return std::nullopt;
    size_t limit = (len == 20) ? (start + 19) : end;
    uint64_t acc = 0;
    for (size_t i = start; i < limit; ++i) {
        uint8_t c = b[i];
        if (c < '0' || c > '9') return std::nullopt;
        acc = acc * 10 + static_cast<uint64_t>(c - '0');
    }
    if (len == 20) {
        uint8_t last = b[start + 19];
        if (last < '0' || last > '9') return std::nullopt;
        uint64_t d = static_cast<uint64_t>(last - '0');
        if (acc > 1844674407370955161ULL || (acc == 1844674407370955161ULL && d > 5)) {
            return std::nullopt;
        }
        acc = acc * 10 + d;
    }
    return acc;
}

inline bool scan_number(const uint8_t* b, size_t n, size_t start, size_t& out_end) noexcept {
    size_t i = start;
    if (i < n && b[i] == '-') ++i;
    if (i >= n) return false;
    if (b[i] == '0') {
        ++i;
    } else if (b[i] >= '1' && b[i] <= '9') {
        ++i;
        while (i < n && b[i] >= '0' && b[i] <= '9') ++i;
    } else {
        return false;
    }
    if (i < n && b[i] == '.') {
        ++i;
        if (i >= n || b[i] < '0' || b[i] > '9') return false;
        while (i < n && b[i] >= '0' && b[i] <= '9') ++i;
    }
    if (i < n && (b[i] == 'e' || b[i] == 'E')) {
        ++i;
        if (i < n && (b[i] == '+' || b[i] == '-')) ++i;
        if (i >= n || b[i] < '0' || b[i] > '9') return false;
        while (i < n && b[i] >= '0' && b[i] <= '9') ++i;
    }
    out_end = i;
    return true;
}

inline void push_u64_ascii(std::string& out, uint64_t val) {
    if (val == 0) {
        out.push_back('0');
        return;
    }
    char buf[20];
    size_t pos = 20;
    while (val > 0) {
        buf[--pos] = static_cast<char>('0' + (val % 10));
        val /= 10;
    }
    out.append(buf + pos, 20 - pos);
}

inline void push_json_escaped(std::string_view s, std::string& out) {
    static constexpr char kHex[] = "0123456789abcdef";
    size_t run_start = 0;
    for (size_t i = 0; i < s.size(); ++i) {
        auto c = static_cast<uint8_t>(s[i]);
        const char* rep = nullptr;
        switch (c) {
            case '"': rep = "\\\""; break;
            case '\\': rep = "\\\\"; break;
            case 0x08: rep = "\\b"; break;
            case 0x0C: rep = "\\f"; break;
            case '\n': rep = "\\n"; break;
            case '\r': rep = "\\r"; break;
            case '\t': rep = "\\t"; break;
            default:
                if (c < 0x20) {
                    if (i > run_start) out.append(s.data() + run_start, i - run_start);
                    char seq[6] = {'\\', 'u', '0', '0', kHex[c >> 4], kHex[c & 0x0F]};
                    out.append(seq, 6);
                    run_start = i + 1;
                }
                break;
        }
        if (rep != nullptr) {
            if (i > run_start) out.append(s.data() + run_start, i - run_start);
            out.append(rep, 2);
            run_start = i + 1;
        }
    }
    if (run_start < s.size()) {
        out.append(s.data() + run_start, s.size() - run_start);
    }
}

inline void push_span_json_interior(const char* raw, const std::string& arena, const StrSpan& span, std::string& out) {
    if (!span.has_escape) {
        out.append(raw + span.offset, span.len);
    } else {
        push_json_escaped(span.view(raw, arena), out);
    }
}

struct ParserState {
    std::string arena;
    std::vector<StrSpan> keys;

    ParserState() {
        arena.reserve(512);
        keys.reserve(64);
    }

    inline void reset() noexcept {
        arena.clear();
        keys.clear();
    }

    inline bool scan_string(const uint8_t* b, size_t n, size_t start, StrSpan& out_span, size_t& out_next) {
        if (start >= n || b[start] != '"') return false;
        const auto* raw = reinterpret_cast<const char*>(b);
        size_t i = start + 1;
        while (i < n) {
            uint8_t c = b[i];
            if (c >= 0x20 && c < 0x80 && c != '"' && c != '\\') {
                ++i;
            } else {
                break;
            }
        }
        if (i < n && b[i] == '"') {
            size_t s0 = start + 1;
            out_span = StrSpan{true, false, static_cast<uint32_t>(s0), static_cast<uint32_t>(i - s0), false};
            out_next = i + 1;
            return true;
        }

        bool has_escape = false;
        size_t arena_start = 0;
        while (i < n) {
            uint8_t c = b[i];
            if (c == '"') {
                if (!has_escape) {
                    size_t s0 = start + 1;
                    out_span = StrSpan{true, false, static_cast<uint32_t>(s0), static_cast<uint32_t>(i - s0), false};
                } else {
                    size_t alen = arena.size() - arena_start;
                    out_span = StrSpan{true, true, static_cast<uint32_t>(arena_start), static_cast<uint32_t>(alen), true};
                }
                out_next = i + 1;
                return true;
            }
            if (c < 0x20) return false;
            if (c == '\\') {
                if (!has_escape) {
                    has_escape = true;
                    arena_start = arena.size();
                    arena.append(raw + start + 1, i - (start + 1));
                }
                ++i;
                if (i >= n) return false;
                switch (b[i]) {
                    case '"': arena.push_back('"'); ++i; break;
                    case '\\': arena.push_back('\\'); ++i; break;
                    case '/': arena.push_back('/'); ++i; break;
                    case 'b': arena.push_back('\x08'); ++i; break;
                    case 'f': arena.push_back('\x0C'); ++i; break;
                    case 'n': arena.push_back('\n'); ++i; break;
                    case 'r': arena.push_back('\r'); ++i; break;
                    case 't': arena.push_back('\t'); ++i; break;
                    case 'u': {
                        uint32_t cp1 = 0;
                        if (!parse_hex4(b, n, i + 1, cp1)) return false;
                        if (cp1 >= 0xD800 && cp1 <= 0xDBFF) {
                            if (i + 6 >= n || b[i + 5] != '\\' || b[i + 6] != 'u') return false;
                            uint32_t cp2 = 0;
                            if (!parse_hex4(b, n, i + 7, cp2)) return false;
                            if (cp2 < 0xDC00 || cp2 > 0xDFFF) return false;
                            uint32_t scalar = 0x10000U + ((cp1 - 0xD800U) << 10) + (cp2 - 0xDC00U);
                            push_utf8_scalar(arena, scalar);
                            i += 11;
                        } else if (cp1 >= 0xDC00 && cp1 <= 0xDFFF) {
                            return false;
                        } else {
                            push_utf8_scalar(arena, cp1);
                            i += 5;
                        }
                        break;
                    }
                    default:
                        return false;
                }
            } else if (c < 0x80) {
                size_t run_start = i;
                ++i;
                while (i < n) {
                    uint8_t d = b[i];
                    if (d >= 0x20 && d < 0x80 && d != '"' && d != '\\') {
                        ++i;
                    } else {
                        break;
                    }
                }
                if (has_escape) {
                    arena.append(raw + run_start, i - run_start);
                }
            } else {
                size_t seq_len = validate_utf8_seq(b, n, i);
                if (seq_len == 0) return false;
                if (has_escape) {
                    arena.append(raw + i, seq_len);
                }
                i += seq_len;
            }
        }
        return false;
    }

    inline bool record_unique_key(const char* raw, const StrSpan& key, size_t key_base) {
        if (keys.size() - key_base >= 256) {
            return false;
        }
        std::string_view needle = key.view(raw, arena);
        for (size_t i = key_base; i < keys.size(); ++i) {
            if (keys[i].view(raw, arena) == needle) {
                return false;
            }
        }
        keys.push_back(key);
        return true;
    }

    bool scan_val(const uint8_t* b, size_t n, size_t start, size_t depth, size_t& out_end) {
        const auto* raw = reinterpret_cast<const char*>(b);
        size_t i = skip_ws(b, n, start);
        if (i >= n) return false;
        uint8_t c = b[i];
        if (c == '"') {
            StrSpan dummy;
            return scan_string(b, n, i, dummy, out_end);
        }
        if (c == '-' || (c >= '0' && c <= '9')) {
            return scan_number(b, n, i, out_end);
        }
        if (c == 't') {
            if (i + 4 <= n && std::memcmp(b + i, "true", 4) == 0) {
                out_end = i + 4;
                return true;
            }
            return false;
        }
        if (c == 'f') {
            if (i + 5 <= n && std::memcmp(b + i, "false", 5) == 0) {
                out_end = i + 5;
                return true;
            }
            return false;
        }
        if (c == 'n') {
            if (i + 4 <= n && std::memcmp(b + i, "null", 4) == 0) {
                out_end = i + 4;
                return true;
            }
            return false;
        }
        if (c == '[') {
            if (depth >= kMaxDepth) return false;
            size_t p = skip_ws(b, n, i + 1);
            if (p < n && b[p] == ']') {
                out_end = p + 1;
                return true;
            }
            for (;;) {
                size_t next_p = 0;
                if (!scan_val(b, n, p, depth + 1, next_p)) return false;
                p = skip_ws(b, n, next_p);
                if (p >= n) return false;
                if (b[p] == ']') {
                    out_end = p + 1;
                    return true;
                }
                if (b[p] != ',') return false;
                ++p;
            }
        }
        if (c == '{') {
            if (depth >= kMaxDepth) return false;
            size_t p = skip_ws(b, n, i + 1);
            if (p < n && b[p] == '}') {
                out_end = p + 1;
                return true;
            }
            size_t key_base = keys.size();
            for (;;) {
                p = skip_ws(b, n, p);
                StrSpan kspan;
                size_t after_k = 0;
                if (!scan_string(b, n, p, kspan, after_k)) return false;
                if (!record_unique_key(raw, kspan, key_base)) return false;
                p = skip_ws(b, n, after_k);
                if (p >= n || b[p] != ':') return false;
                size_t after_v = 0;
                if (!scan_val(b, n, p + 1, depth + 1, after_v)) return false;
                p = skip_ws(b, n, after_v);
                if (p >= n) return false;
                if (b[p] == '}') {
                    keys.resize(key_base);
                    out_end = p + 1;
                    return true;
                }
                if (b[p] != ',') return false;
                ++p;
            }
        }
        return false;
    }

    bool scan_bool_or_null(const uint8_t* b, size_t n, size_t start, size_t depth, bool& schema_ok, size_t& out_end) {
        size_t vs = skip_ws(b, n, start);
        if (!scan_val(b, n, vs, depth, out_end)) return false;
        if (b[vs] != 't' && b[vs] != 'f' && b[vs] != 'n') schema_ok = false;
        return true;
    }

    bool scan_str_or_null(const uint8_t* b, size_t n, size_t start, size_t depth, bool& schema_ok, size_t& out_end) {
        size_t vs = skip_ws(b, n, start);
        if (!scan_val(b, n, vs, depth, out_end)) return false;
        if (b[vs] != '"' && b[vs] != 'n') schema_ok = false;
        return true;
    }

    bool scan_fs_caps(const uint8_t* b, size_t n, size_t start, size_t depth, bool& schema_ok, size_t& out_end) {
        const auto* raw = reinterpret_cast<const char*>(b);
        size_t s = skip_ws(b, n, start);
        if (s >= n) return false;
        if (b[s] == 'n') return scan_val(b, n, s, depth, out_end);
        if (b[s] != '{') {
            schema_ok = false;
            return scan_val(b, n, s, depth, out_end);
        }
        if (depth >= kMaxDepth) return false;
        size_t p = skip_ws(b, n, s + 1);
        if (p < n && b[p] == '}') {
            out_end = p + 1;
            return true;
        }
        size_t key_base = keys.size();
        for (;;) {
            p = skip_ws(b, n, p);
            StrSpan kspan;
            size_t after_k = 0;
            if (!scan_string(b, n, p, kspan, after_k)) return false;
            if (!record_unique_key(raw, kspan, key_base)) return false;
            size_t colon = skip_ws(b, n, after_k);
            if (colon >= n || b[colon] != ':') return false;
            std::string_view kv = kspan.view(raw, arena);
            size_t ve = 0;
            if (kv == "readTextFile" || kv == "writeTextFile") {
                if (!scan_bool_or_null(b, n, colon + 1, depth + 1, schema_ok, ve)) return false;
            } else {
                if (!scan_val(b, n, colon + 1, depth + 1, ve)) return false;
            }
            p = skip_ws(b, n, ve);
            if (p >= n) return false;
            if (b[p] == '}') {
                keys.resize(key_base);
                out_end = p + 1;
                return true;
            }
            if (b[p] != ',') return false;
            ++p;
        }
    }

    bool scan_client_caps(const uint8_t* b, size_t n, size_t start, size_t depth, bool& schema_ok, size_t& out_end) {
        const auto* raw = reinterpret_cast<const char*>(b);
        size_t s = skip_ws(b, n, start);
        if (s >= n) return false;
        if (b[s] == 'n') return scan_val(b, n, s, depth, out_end);
        if (b[s] != '{') {
            schema_ok = false;
            return scan_val(b, n, s, depth, out_end);
        }
        if (depth >= kMaxDepth) return false;
        size_t p = skip_ws(b, n, s + 1);
        if (p < n && b[p] == '}') {
            out_end = p + 1;
            return true;
        }
        size_t key_base = keys.size();
        for (;;) {
            p = skip_ws(b, n, p);
            StrSpan kspan;
            size_t after_k = 0;
            if (!scan_string(b, n, p, kspan, after_k)) return false;
            if (!record_unique_key(raw, kspan, key_base)) return false;
            size_t colon = skip_ws(b, n, after_k);
            if (colon >= n || b[colon] != ':') return false;
            std::string_view kv = kspan.view(raw, arena);
            size_t ve = 0;
            if (kv == "terminal") {
                if (!scan_bool_or_null(b, n, colon + 1, depth + 1, schema_ok, ve)) return false;
            } else if (kv == "fs") {
                if (!scan_fs_caps(b, n, colon + 1, depth + 1, schema_ok, ve)) return false;
            } else {
                if (!scan_val(b, n, colon + 1, depth + 1, ve)) return false;
            }
            p = skip_ws(b, n, ve);
            if (p >= n) return false;
            if (b[p] == '}') {
                keys.resize(key_base);
                out_end = p + 1;
                return true;
            }
            if (b[p] != ',') return false;
            ++p;
        }
    }

    bool scan_client_info(const uint8_t* b, size_t n, size_t start, size_t depth, bool& schema_ok, size_t& out_end) {
        const auto* raw = reinterpret_cast<const char*>(b);
        size_t s = skip_ws(b, n, start);
        if (s >= n) return false;
        if (b[s] == 'n') return scan_val(b, n, s, depth, out_end);
        if (b[s] != '{') {
            schema_ok = false;
            return scan_val(b, n, s, depth, out_end);
        }
        if (depth >= kMaxDepth) return false;
        size_t p = skip_ws(b, n, s + 1);
        if (p < n && b[p] == '}') {
            out_end = p + 1;
            return true;
        }
        size_t key_base = keys.size();
        for (;;) {
            p = skip_ws(b, n, p);
            StrSpan kspan;
            size_t after_k = 0;
            if (!scan_string(b, n, p, kspan, after_k)) return false;
            if (!record_unique_key(raw, kspan, key_base)) return false;
            size_t colon = skip_ws(b, n, after_k);
            if (colon >= n || b[colon] != ':') return false;
            std::string_view kv = kspan.view(raw, arena);
            size_t ve = 0;
            if (kv == "name" || kv == "version") {
                if (!scan_str_or_null(b, n, colon + 1, depth + 1, schema_ok, ve)) return false;
            } else {
                if (!scan_val(b, n, colon + 1, depth + 1, ve)) return false;
            }
            p = skip_ws(b, n, ve);
            if (p >= n) return false;
            if (b[p] == '}') {
                keys.resize(key_base);
                out_end = p + 1;
                return true;
            }
            if (b[p] != ',') return false;
            ++p;
        }
    }

    bool scan_init_params(const uint8_t* b, size_t n, size_t start, size_t depth, bool& schema_ok, size_t& out_end) {
        const auto* raw = reinterpret_cast<const char*>(b);
        size_t s = skip_ws(b, n, start);
        if (s >= n) return false;
        if (b[s] != '{') {
            schema_ok = false;
            return scan_val(b, n, s, depth, out_end);
        }
        if (depth >= kMaxDepth) return false;
        size_t p = skip_ws(b, n, s + 1);
        if (p < n && b[p] == '}') {
            schema_ok = false;
            out_end = p + 1;
            return true;
        }
        size_t key_base = keys.size();
        bool proto_ok = false;
        for (;;) {
            p = skip_ws(b, n, p);
            StrSpan kspan;
            size_t after_k = 0;
            if (!scan_string(b, n, p, kspan, after_k)) return false;
            if (!record_unique_key(raw, kspan, key_base)) return false;
            size_t colon = skip_ws(b, n, after_k);
            if (colon >= n || b[colon] != ':') return false;
            size_t vs = skip_ws(b, n, colon + 1);
            std::string_view kv = kspan.view(raw, arena);
            size_t ve = 0;
            if (kv == "protocolVersion") {
                if (!scan_val(b, n, vs, depth + 1, ve)) return false;
                if (parse_u64_span(b, n, vs, ve).has_value()) {
                    proto_ok = true;
                } else {
                    schema_ok = false;
                }
            } else if (kv == "clientCapabilities") {
                if (!scan_client_caps(b, n, vs, depth + 1, schema_ok, ve)) return false;
            } else if (kv == "clientInfo") {
                if (!scan_client_info(b, n, vs, depth + 1, schema_ok, ve)) return false;
            } else {
                if (!scan_val(b, n, vs, depth + 1, ve)) return false;
            }
            p = skip_ws(b, n, ve);
            if (p >= n) return false;
            if (b[p] == '}') {
                keys.resize(key_base);
                if (!proto_ok) schema_ok = false;
                out_end = p + 1;
                return true;
            }
            if (b[p] != ',') return false;
            ++p;
        }
    }

    bool scan_session_new_params(const uint8_t* b, size_t n, size_t start, size_t depth, bool& schema_ok, size_t& out_end) {
        const auto* raw = reinterpret_cast<const char*>(b);
        size_t s = skip_ws(b, n, start);
        if (s >= n) return false;
        if (b[s] != '{') {
            schema_ok = false;
            return scan_val(b, n, s, depth, out_end);
        }
        if (depth >= kMaxDepth) return false;
        size_t p = skip_ws(b, n, s + 1);
        if (p < n && b[p] == '}') {
            schema_ok = false;
            out_end = p + 1;
            return true;
        }
        size_t key_base = keys.size();
        bool cwd_ok = false;
        for (;;) {
            p = skip_ws(b, n, p);
            StrSpan kspan;
            size_t after_k = 0;
            if (!scan_string(b, n, p, kspan, after_k)) return false;
            if (!record_unique_key(raw, kspan, key_base)) return false;
            size_t colon = skip_ws(b, n, after_k);
            if (colon >= n || b[colon] != ':') return false;
            size_t vs = skip_ws(b, n, colon + 1);
            std::string_view kv = kspan.view(raw, arena);
            size_t ve = 0;
            if (kv == "cwd") {
                if (!scan_val(b, n, vs, depth + 1, ve)) return false;
                if (b[vs] == '"') cwd_ok = true;
                else schema_ok = false;
            } else if (kv == "mcpServers") {
                if (!scan_val(b, n, vs, depth + 1, ve)) return false;
                if (b[vs] != '[' && b[vs] != 'n') schema_ok = false;
            } else {
                if (!scan_val(b, n, vs, depth + 1, ve)) return false;
            }
            p = skip_ws(b, n, ve);
            if (p >= n) return false;
            if (b[p] == '}') {
                keys.resize(key_base);
                if (!cwd_ok) schema_ok = false;
                out_end = p + 1;
                return true;
            }
            if (b[p] != ',') return false;
            ++p;
        }
    }

    bool scan_prompt_elem(
        const uint8_t* b,
        size_t n,
        size_t start,
        size_t depth,
        bool& schema_ok,
        StrSpan& first_text,
        size_t& out_end
    ) {
        const auto* raw = reinterpret_cast<const char*>(b);
        size_t s = skip_ws(b, n, start);
        if (s >= n) return false;
        if (b[s] != '{') {
            schema_ok = false;
            return scan_val(b, n, s, depth, out_end);
        }
        if (depth >= kMaxDepth) return false;
        size_t p = skip_ws(b, n, s + 1);
        if (p < n && b[p] == '}') {
            schema_ok = false;
            out_end = p + 1;
            return true;
        }
        size_t key_base = keys.size();
        StrSpan type_span;
        StrSpan text_span;
        bool type_is_str = false;
        bool text_is_str = false;
        for (;;) {
            p = skip_ws(b, n, p);
            StrSpan kspan;
            size_t after_k = 0;
            if (!scan_string(b, n, p, kspan, after_k)) return false;
            if (!record_unique_key(raw, kspan, key_base)) return false;
            size_t colon = skip_ws(b, n, after_k);
            if (colon >= n || b[colon] != ':') return false;
            size_t vs = skip_ws(b, n, colon + 1);
            if (vs >= n) return false;
            std::string_view kv = kspan.view(raw, arena);
            size_t ve = 0;
            if (kv == "type") {
                if (b[vs] == '"') {
                    if (!scan_string(b, n, vs, type_span, ve)) return false;
                    type_is_str = true;
                } else {
                    schema_ok = false;
                    if (!scan_val(b, n, vs, depth + 1, ve)) return false;
                }
            } else if (kv == "text") {
                if (b[vs] == '"') {
                    if (!scan_string(b, n, vs, text_span, ve)) return false;
                    text_is_str = true;
                } else {
                    if (!scan_val(b, n, vs, depth + 1, ve)) return false;
                }
            } else {
                if (!scan_val(b, n, vs, depth + 1, ve)) return false;
            }
            p = skip_ws(b, n, ve);
            if (p >= n) return false;
            if (b[p] == '}') {
                keys.resize(key_base);
                if (!type_is_str) {
                    schema_ok = false;
                } else if (type_span.view(raw, arena) == "text") {
                    if (!text_is_str) {
                        schema_ok = false;
                    } else if (!first_text.present) {
                        first_text = text_span;
                    }
                }
                out_end = p + 1;
                return true;
            }
            if (b[p] != ',') return false;
            ++p;
        }
    }

    bool scan_prompt_array(
        const uint8_t* b,
        size_t n,
        size_t start,
        size_t depth,
        bool& schema_ok,
        StrSpan& first_text,
        size_t& out_end
    ) {
        size_t s = skip_ws(b, n, start);
        if (s >= n) return false;
        if (b[s] != '[') {
            schema_ok = false;
            return scan_val(b, n, s, depth, out_end);
        }
        if (depth >= kMaxDepth) return false;
        size_t p = skip_ws(b, n, s + 1);
        if (p < n && b[p] == ']') {
            schema_ok = false;
            out_end = p + 1;
            return true;
        }
        for (;;) {
            size_t after_elem = 0;
            if (!scan_prompt_elem(b, n, p, depth + 1, schema_ok, first_text, after_elem)) return false;
            p = skip_ws(b, n, after_elem);
            if (p >= n) return false;
            if (b[p] == ']') {
                if (!first_text.present) schema_ok = false;
                out_end = p + 1;
                return true;
            }
            if (b[p] != ',') return false;
            ++p;
        }
    }

    bool scan_prompt_params(
        const uint8_t* b,
        size_t n,
        size_t start,
        size_t depth,
        bool& schema_ok,
        StrSpan& sess_out,
        StrSpan& first_text_out,
        size_t& out_end
    ) {
        const auto* raw = reinterpret_cast<const char*>(b);
        size_t s = skip_ws(b, n, start);
        if (s >= n) return false;
        if (b[s] != '{') {
            schema_ok = false;
            return scan_val(b, n, s, depth, out_end);
        }
        if (depth >= kMaxDepth) return false;
        size_t p = skip_ws(b, n, s + 1);
        if (p < n && b[p] == '}') {
            schema_ok = false;
            out_end = p + 1;
            return true;
        }
        size_t key_base = keys.size();
        bool seen_sess = false;
        bool seen_prompt = false;
        for (;;) {
            p = skip_ws(b, n, p);
            StrSpan kspan;
            size_t after_k = 0;
            if (!scan_string(b, n, p, kspan, after_k)) return false;
            if (!record_unique_key(raw, kspan, key_base)) return false;
            size_t colon = skip_ws(b, n, after_k);
            if (colon >= n || b[colon] != ':') return false;
            size_t vs = skip_ws(b, n, colon + 1);
            if (vs >= n) return false;
            std::string_view kv = kspan.view(raw, arena);
            size_t ve = 0;
            if (kv == "sessionId") {
                seen_sess = true;
                if (b[vs] == '"') {
                    if (!scan_string(b, n, vs, sess_out, ve)) return false;
                } else {
                    schema_ok = false;
                    if (!scan_val(b, n, vs, depth + 1, ve)) return false;
                }
            } else if (kv == "prompt") {
                seen_prompt = true;
                if (!scan_prompt_array(b, n, vs, depth + 1, schema_ok, first_text_out, ve)) return false;
            } else {
                if (!scan_val(b, n, vs, depth + 1, ve)) return false;
            }
            p = skip_ws(b, n, ve);
            if (p >= n) return false;
            if (b[p] == '}') {
                keys.resize(key_base);
                if (!seen_sess || !seen_prompt || !sess_out.present || !first_text_out.present) {
                    schema_ok = false;
                }
                out_end = p + 1;
                return true;
            }
            if (b[p] != ',') return false;
            ++p;
        }
    }
};

inline void write_rpc_error(std::string& out, std::optional<uint64_t> id, int code, std::string_view msg) {
    out.append("{\"jsonrpc\":\"2.0\",\"id\":");
    if (id.has_value()) {
        push_u64_ascii(out, *id);
    } else {
        out.append("null");
    }
    out.append(",\"error\":{\"code\":");
    switch (code) {
        case -32700: out.append("-32700"); break;
        case -32600: out.append("-32600"); break;
        case -32601: out.append("-32601"); break;
        case -32602: out.append("-32602"); break;
        default: out.append("-32603"); break;
    }
    out.append(",\"message\":\"");
    out.append(msg);
    out.append("\"}}\n");
}

void handle_frame(std::string_view raw_line, ParserState& state, std::string& out) {
    std::string_view trimmed = trim_bom_ws(raw_line);
    if (trimmed.empty()) return;

    const auto* b = reinterpret_cast<const uint8_t*>(trimmed.data());
    const auto* raw = trimmed.data();
    size_t n = trimmed.size();
    state.reset();

    if (b[0] != '{') {
        size_t end_i = 0;
        if (state.scan_val(b, n, 0, 0, end_i) && skip_ws(b, n, end_i) == n) {
            write_rpc_error(out, std::nullopt, -32600, "JSON-RPC 2.0 frame must be a JSON object");
        } else {
            write_rpc_error(out, std::nullopt, -32700, "malformed RFC 8259 JSON or nesting depth > 64");
        }
        return;
    }

    size_t p = skip_ws(b, n, 1);
    if (p < n && b[p] == '}') {
        if (skip_ws(b, n, p + 1) != n) {
            write_rpc_error(out, std::nullopt, -32700, "malformed RFC 8259 JSON or nesting depth > 64");
        } else {
            write_rpc_error(out, std::nullopt, -32600, "missing or invalid jsonrpc 2.0 field");
        }
        return;
    }

    size_t key_base = 0;
    bool jsonrpc_ok = false;
    bool has_id_key = false;
    std::optional<uint64_t> id_val;
    bool has_method_key = false;
    MethodKind method_kind = MethodKind::Unset;
    StrSpan method_span;
    bool has_params_key = false;
    bool params_schema_ok = true;
    std::optional<size_t> deferred_params_start;
    bool has_result_key = false;
    bool has_error_key = false;
    StrSpan sess_span;
    StrSpan first_text_span;

    for (;;) {
        p = skip_ws(b, n, p);
        StrSpan kspan;
        size_t after_k = 0;
        if (!state.scan_string(b, n, p, kspan, after_k)) {
            write_rpc_error(out, std::nullopt, -32700, "malformed RFC 8259 JSON or nesting depth > 64");
            return;
        }
        if (!state.record_unique_key(raw, kspan, key_base)) {
            write_rpc_error(out, std::nullopt, -32700, "duplicate object key in JSON");
            return;
        }
        size_t colon = skip_ws(b, n, after_k);
        if (colon >= n || b[colon] != ':') {
            write_rpc_error(out, std::nullopt, -32700, "malformed RFC 8259 JSON or nesting depth > 64");
            return;
        }
        size_t vs = skip_ws(b, n, colon + 1);
        if (vs >= n) {
            write_rpc_error(out, std::nullopt, -32700, "malformed RFC 8259 JSON or nesting depth > 64");
            return;
        }

        std::string_view kv = kspan.view(raw, state.arena);
        size_t ve = 0;
        bool ok = false;
        if (kv == "jsonrpc") {
            if (b[vs] == '"') {
                StrSpan vspan;
                ok = state.scan_string(b, n, vs, vspan, ve);
                if (ok) jsonrpc_ok = (vspan.view(raw, state.arena) == "2.0");
            } else {
                ok = state.scan_val(b, n, vs, 1, ve);
            }
        } else if (kv == "id") {
            has_id_key = true;
            ok = state.scan_val(b, n, vs, 1, ve);
            if (ok) id_val = parse_u64_span(b, n, vs, ve);
        } else if (kv == "method") {
            has_method_key = true;
            if (b[vs] == '"') {
                ok = state.scan_string(b, n, vs, method_span, ve);
                if (ok) method_kind = classify_method_view(method_span.view(raw, state.arena));
            } else {
                method_kind = MethodKind::InvalidType;
                ok = state.scan_val(b, n, vs, 1, ve);
            }
        } else if (kv == "params") {
            has_params_key = true;
            switch (method_kind) {
                case MethodKind::SessionPrompt:
                    ok = state.scan_prompt_params(b, n, vs, 1, params_schema_ok, sess_span, first_text_span, ve);
                    break;
                case MethodKind::SessionNew:
                    ok = state.scan_session_new_params(b, n, vs, 1, params_schema_ok, ve);
                    break;
                case MethodKind::Initialize:
                    ok = state.scan_init_params(b, n, vs, 1, params_schema_ok, ve);
                    break;
                case MethodKind::Unset:
                    deferred_params_start = vs;
                    ok = state.scan_val(b, n, vs, 1, ve);
                    break;
                default:
                    ok = state.scan_val(b, n, vs, 1, ve);
                    break;
            }
        } else if (kv == "result") {
            has_result_key = true;
            ok = state.scan_val(b, n, vs, 1, ve);
        } else if (kv == "error") {
            has_error_key = true;
            ok = state.scan_val(b, n, vs, 1, ve);
        } else {
            ok = state.scan_val(b, n, vs, 1, ve);
        }

        if (!ok) {
            write_rpc_error(out, std::nullopt, -32700, "malformed RFC 8259 JSON or nesting depth > 64");
            return;
        }
        p = skip_ws(b, n, ve);
        if (p >= n) {
            write_rpc_error(out, std::nullopt, -32700, "malformed RFC 8259 JSON or nesting depth > 64");
            return;
        }
        if (b[p] == '}') {
            if (skip_ws(b, n, p + 1) != n) {
                write_rpc_error(out, std::nullopt, -32700, "malformed RFC 8259 JSON or nesting depth > 64");
                return;
            }
            break;
        }
        if (b[p] != ',') {
            write_rpc_error(out, std::nullopt, -32700, "malformed RFC 8259 JSON or nesting depth > 64");
            return;
        }
        ++p;
    }

    if (!has_method_key && (has_result_key || has_error_key) && jsonrpc_ok) {
        return;
    }
    if (has_id_key && !id_val.has_value()) {
        write_rpc_error(out, std::nullopt, -32600, "id must be a u64 integer");
        return;
    }
    if (!jsonrpc_ok) {
        write_rpc_error(out, id_val, -32600, "missing or invalid jsonrpc 2.0 field");
        return;
    }
    if (!has_method_key || method_kind == MethodKind::InvalidType) {
        write_rpc_error(out, id_val, -32600, "missing or non-string method field");
        return;
    }

    if (deferred_params_start.has_value()) {
        state.keys.clear();
        size_t dummy_end = 0;
        switch (method_kind) {
            case MethodKind::SessionPrompt:
                (void)state.scan_prompt_params(b, n, *deferred_params_start, 1, params_schema_ok, sess_span, first_text_span, dummy_end);
                break;
            case MethodKind::SessionNew:
                (void)state.scan_session_new_params(b, n, *deferred_params_start, 1, params_schema_ok, dummy_end);
                break;
            case MethodKind::Initialize:
                (void)state.scan_init_params(b, n, *deferred_params_start, 1, params_schema_ok, dummy_end);
                break;
            default:
                break;
        }
    }

    switch (method_kind) {
        case MethodKind::SessionPrompt: {
            if (!id_val.has_value()) return;
            if (!has_params_key || !params_schema_ok) {
                write_rpc_error(out, id_val, -32602, "invalid or missing session/prompt params");
                return;
            }
            out.append("{\"jsonrpc\":\"2.0\",\"method\":\"session/update\",\"params\":{\"sessionId\":\"");
            push_span_json_interior(raw, state.arena, sess_span, out);
            out.append("\",\"update\":{\"sessionUpdate\":\"agent_message_chunk\",\"content\":{\"type\":\"text\",\"text\":\"echo(cpp20): ");
            push_span_json_interior(raw, state.arena, first_text_span, out);
            out.append("\"}}}}\n{\"jsonrpc\":\"2.0\",\"id\":");
            push_u64_ascii(out, *id_val);
            out.append(",\"result\":{\"stopReason\":\"end_turn\"}}\n");
            break;
        }
        case MethodKind::SessionNew: {
            if (!id_val.has_value()) return;
            if (!has_params_key || !params_schema_ok) {
                write_rpc_error(out, id_val, -32602, "invalid or missing session/new params");
                return;
            }
            out.append("{\"jsonrpc\":\"2.0\",\"id\":");
            push_u64_ascii(out, *id_val);
            out.append(",\"result\":{\"sessionId\":\"sess_cpp_01\"}}\n");
            break;
        }
        case MethodKind::Initialize: {
            if (!id_val.has_value()) return;
            if (!has_params_key || !params_schema_ok) {
                write_rpc_error(out, id_val, -32602, "invalid or missing initialize params");
                return;
            }
            out.append("{\"jsonrpc\":\"2.0\",\"id\":");
            push_u64_ascii(out, *id_val);
            out.append(",\"result\":{\"protocolVersion\":1,\"agentCapabilities\":{\"loadSession\":false,\"promptCapabilities\":{\"image\":false,\"embeddedContext\":false}},\"agentInfo\":{\"name\":\"cpp20-stdlib-echo\",\"version\":\"0.2.2\"}}}\n");
            break;
        }
        case MethodKind::SessionCancel: {
            if (id_val.has_value()) {
                write_rpc_error(out, id_val, -32600, "session/cancel must be a notification without id");
            }
            break;
        }
        case MethodKind::Unknown: {
            if (id_val.has_value()) {
                out.append("{\"jsonrpc\":\"2.0\",\"id\":");
                push_u64_ascii(out, *id_val);
                out.append(",\"error\":{\"code\":-32601,\"message\":\"unsupported method: ");
                push_span_json_interior(raw, state.arena, method_span, out);
                out.append("\"}}\n");
            }
            break;
        }
        default:
            break;
    }
}

inline intptr_t os_read_stdin(char* buf, size_t cap) noexcept {
    for (;;) {
#ifdef _WIN32
        int n = _read(0, buf, static_cast<unsigned int>(cap));
#else
        ssize_t n = ::read(STDIN_FILENO, buf, cap);
#endif
        if (n < 0 && errno == EINTR) continue;
        return static_cast<intptr_t>(n);
    }
}

inline bool os_write_all_stdout(const char* data, size_t len) noexcept {
    size_t written = 0;
    while (written < len) {
        size_t rem = len - written;
#ifdef _WIN32
        unsigned int chunk = rem > 0x7FFFFFFFU ? 0x7FFFFFFFU : static_cast<unsigned int>(rem);
        int w = _write(1, data + written, chunk);
#else
        ssize_t w = ::write(STDOUT_FILENO, data + written, rem);
#endif
        if (w < 0) {
            if (errno == EINTR) continue;
            return false;
        }
        if (w == 0) return false;
        written += static_cast<size_t>(w);
    }
    return true;
}

inline bool flush_out(std::string& out) noexcept {
    if (out.empty()) return true;
    bool ok = os_write_all_stdout(out.data(), out.size());
    out.clear();
    return ok;
}

}  // namespace

int main() {
#ifdef _WIN32
    _setmode(_fileno(stdin), _O_BINARY);
    _setmode(_fileno(stdout), _O_BINARY);
#endif
    std::vector<char> chunk(kIoBufCap);
    std::string pending;
    std::string out;
    out.reserve(kIoBufCap);
    ParserState state;
    size_t scan_from = 0;

    for (;;) {
        intptr_t n_signed = os_read_stdin(chunk.data(), chunk.size());
        if (n_signed < 0) break;
        if (n_signed == 0) {
            if (!pending.empty()) {
                if (pending.size() <= kMaxFrameBytes) {
                    handle_frame(pending, state, out);
                    (void)flush_out(out);
                }
                pending.clear();
            }
            break;
        }
        size_t n = static_cast<size_t>(n_signed);
        if (pending.empty()) {
            size_t line_start = 0;
            while (line_start < n) {
                const void* nl_ptr = std::memchr(chunk.data() + line_start, '\n', n - line_start);
                if (nl_ptr == nullptr) break;
                size_t nl = static_cast<size_t>(static_cast<const char*>(nl_ptr) - chunk.data());
                if (nl - line_start > kMaxFrameBytes) {
                    (void)flush_out(out);
                    return 0;
                }
                handle_frame(std::string_view(chunk.data() + line_start, nl - line_start), state, out);
                if (out.size() >= kFlushWatermark && !flush_out(out)) return 0;
                line_start = nl + 1;
            }
            if (!flush_out(out)) return 0;
            if (line_start < n) {
                size_t rem = n - line_start;
                if (rem > kMaxFrameBytes) return 0;
                pending.append(chunk.data() + line_start, rem);
                scan_from = rem;
            }
        } else {
            pending.append(chunk.data(), n);
            size_t vlen = pending.size();
            size_t line_start = 0;
            size_t search_at = scan_from;
            while (search_at < vlen) {
                const void* nl_ptr = std::memchr(pending.data() + search_at, '\n', vlen - search_at);
                if (nl_ptr == nullptr) break;
                size_t nl = static_cast<size_t>(static_cast<const char*>(nl_ptr) - pending.data());
                if (nl - line_start > kMaxFrameBytes) {
                    (void)flush_out(out);
                    return 0;
                }
                handle_frame(std::string_view(pending.data() + line_start, nl - line_start), state, out);
                if (out.size() >= kFlushWatermark && !flush_out(out)) return 0;
                line_start = nl + 1;
                search_at = line_start;
            }
            if (!flush_out(out)) return 0;
            if (line_start == vlen) {
                pending.clear();
                scan_from = 0;
            } else if (line_start > 0) {
                size_t rem = vlen - line_start;
                if (rem > kMaxFrameBytes) return 0;
                pending.erase(0, line_start);
                scan_from = rem;
            } else {
                scan_from = vlen;
                if (scan_from > kMaxFrameBytes) return 0;
            }
        }
    }
    return 0;
}
