#include <cctype>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <optional>
#include <string>
#include <string_view>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif

namespace {

size_t skip_ws(std::string_view s, size_t i) {
    while (i < s.size() && (s[i] == ' ' || s[i] == '\t' || s[i] == '\r' || s[i] == '\n')) {
        ++i;
    }
    return i;
}

bool scan_json_string(std::string_view s, size_t start_quote, std::string& out, size_t& next_i) {
    if (start_quote >= s.size() || s[start_quote] != '"') return false;
    out.clear();
    size_t i = start_quote + 1;
    while (i < s.size()) {
        char c = s[i];
        if (c == '"') {
            next_i = i + 1;
            return true;
        }
        if (c == '\\') {
            ++i;
            if (i >= s.size()) return false;
            switch (s[i]) {
                case '"': out.push_back('"'); break;
                case '\\': out.push_back('\\'); break;
                case '/': out.push_back('/'); break;
                case 'b': out.push_back('\b'); break;
                case 'f': out.push_back('\f'); break;
                case 'n': out.push_back('\n'); break;
                case 'r': out.push_back('\r'); break;
                case 't': out.push_back('\t'); break;
                case 'u': {
                    if (i + 4 >= s.size()) return false;
                    unsigned int cp = 0;
                    for (size_t k = 1; k <= 4; ++k) {
                        char h = s[i + k];
                        cp <<= 4;
                        if (h >= '0' && h <= '9') cp |= static_cast<unsigned int>(h - '0');
                        else if (h >= 'a' && h <= 'f') cp |= static_cast<unsigned int>(10 + h - 'a');
                        else if (h >= 'A' && h <= 'F') cp |= static_cast<unsigned int>(10 + h - 'A');
                        else return false;
                    }
                    if (cp < 0x80) {
                        out.push_back(static_cast<char>(cp));
                    } else if (cp < 0x800) {
                        out.push_back(static_cast<char>(0xC0 | (cp >> 6)));
                        out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
                    } else {
                        out.push_back(static_cast<char>(0xE0 | (cp >> 12)));
                        out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
                        out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
                    }
                    i += 4;
                    break;
                }
                default: out.push_back(s[i]); break;
            }
        } else {
            out.push_back(c);
        }
        ++i;
    }
    return false;
}

std::optional<size_t> find_key_value_offset(std::string_view s, std::string_view target_key) {
    size_t i = 0;
    std::string key_buf;
    key_buf.reserve(32);
    while (i < s.size()) {
        if (s[i] == '"') {
            size_t next_i = 0;
            if (!scan_json_string(s, i, key_buf, next_i)) return std::nullopt;
            size_t after_key = skip_ws(s, next_i);
            if (after_key < s.size() && s[after_key] == ':') {
                if (key_buf == target_key) {
                    return skip_ws(s, after_key + 1);
                }
                i = after_key + 1;
                continue;
            }
            i = next_i;
            continue;
        }
        ++i;
    }
    return std::nullopt;
}

std::optional<uint64_t> extract_u64_field(std::string_view s, std::string_view key) {
    auto pos = find_key_value_offset(s, key);
    if (!pos) return std::nullopt;
    auto rest = s.substr(*pos);
    size_t end = 0;
    while (end < rest.size() && std::isdigit(static_cast<unsigned char>(rest[end]))) ++end;
    if (end == 0) return std::nullopt;
    uint64_t val = 0;
    for (size_t i = 0; i < end; ++i) {
        val = val * 10 + static_cast<uint64_t>(rest[i] - '0');
    }
    return val;
}

std::optional<std::string> extract_str_field(std::string_view s, std::string_view key) {
    auto pos = find_key_value_offset(s, key);
    if (!pos) return std::nullopt;
    std::string val;
    size_t next_i = 0;
    if (!scan_json_string(s, *pos, val, next_i)) return std::nullopt;
    return val;
}

void json_escape(std::string_view s, std::string& out) {
    char hex_buf[8];
    for (unsigned char uc : s) {
        switch (uc) {
            case '"': out.append("\\\""); break;
            case '\\': out.append("\\\\"); break;
            case '\n': out.append("\\n"); break;
            case '\r': out.append("\\r"); break;
            case '\t': out.append("\\t"); break;
            default:
                if (uc < 0x20) {
                    std::snprintf(hex_buf, sizeof(hex_buf), "\\u%04x", static_cast<unsigned int>(uc));
                    out.append(hex_buf);
                } else {
                    out.push_back(static_cast<char>(uc));
                }
                break;
        }
    }
}

std::string_view trim_bom_ws(std::string_view s) {
    while (!s.empty() && std::isspace(static_cast<unsigned char>(s.front()))) s.remove_prefix(1);
    if (s.size() >= 3 &&
        static_cast<unsigned char>(s[0]) == 0xEF &&
        static_cast<unsigned char>(s[1]) == 0xBB &&
        static_cast<unsigned char>(s[2]) == 0xBF) {
        s.remove_prefix(3);
    }
    while (!s.empty() && std::isspace(static_cast<unsigned char>(s.front()))) s.remove_prefix(1);
    while (!s.empty() && std::isspace(static_cast<unsigned char>(s.back()))) s.remove_suffix(1);
    return s;
}

void handle_line(std::string_view raw, std::string& out) {
    auto trimmed = trim_bom_ws(raw);
    if (trimmed.empty()) return;
    auto ver = extract_str_field(trimmed, "jsonrpc");
    if (trimmed.front() != '{' || !ver || *ver != "2.0") {
        out.append("{\"jsonrpc\":\"2.0\",\"id\":null,\"error\":{\"code\":-32700,\"message\":\"parse error\"}}\n");
        return;
    }
    auto id = extract_u64_field(trimmed, "id");
    auto method = extract_str_field(trimmed, "method");
    if (!method) {
        if (id) {
            out.append("{\"jsonrpc\":\"2.0\",\"id\":");
            out.append(std::to_string(*id));
            out.append(",\"error\":{\"code\":-32600,\"message\":\"missing method\"}}\n");
        } else {
            out.append("{\"jsonrpc\":\"2.0\",\"id\":null,\"error\":{\"code\":-32600,\"message\":\"missing method\"}}\n");
        }
        return;
    }
    if (*method == "initialize") {
        if (id) {
            out.append("{\"jsonrpc\":\"2.0\",\"id\":");
            out.append(std::to_string(*id));
            out.append(",\"result\":{\"protocolVersion\":1,\"agentCapabilities\":{\"loadSession\":false,\"promptCapabilities\":{\"image\":false,\"embeddedContext\":false}},\"agentInfo\":{\"name\":\"cpp20-stdlib-echo\",\"version\":\"23.1.7\"}}}\n");
        }
    } else if (*method == "session/new") {
        if (id) {
            out.append("{\"jsonrpc\":\"2.0\",\"id\":");
            out.append(std::to_string(*id));
            out.append(",\"result\":{\"sessionId\":\"sess_cpp_01\"}}\n");
        }
    } else if (*method == "session/prompt") {
        if (id) {
            auto sess = extract_str_field(trimmed, "sessionId").value_or("sess_cpp_01");
            auto txt = extract_str_field(trimmed, "text").value_or("");
            out.append("{\"jsonrpc\":\"2.0\",\"method\":\"session/update\",\"params\":{\"sessionId\":\"");
            json_escape(sess, out);
            out.append("\",\"update\":{\"sessionUpdate\":\"agent_message_chunk\",\"content\":{\"type\":\"text\",\"text\":\"echo(cpp20): ");
            json_escape(txt, out);
            out.append("\"}}}}\n{\"jsonrpc\":\"2.0\",\"id\":");
            out.append(std::to_string(*id));
            out.append(",\"result\":{\"stopReason\":\"end_turn\"}}\n");
        }
    } else if (*method == "session/cancel") {
        // Notification: no reply per JSON-RPC 2.0
    } else {
        if (id) {
            out.append("{\"jsonrpc\":\"2.0\",\"id\":");
            out.append(std::to_string(*id));
            out.append(",\"error\":{\"code\":-32601,\"message\":\"method not found\"}}\n");
        }
    }
}

}  // namespace

int main() {
#ifdef _WIN32
    _setmode(_fileno(stdin), _O_BINARY);
    _setmode(_fileno(stdout), _O_BINARY);
#endif
    char buf[8192];
    std::string line;
    std::string out;
    line.reserve(512);
    out.reserve(1024);
    while (std::fgets(buf, sizeof(buf), stdin) != nullptr) {
        size_t n = std::strlen(buf);
        line.append(buf, n);
        if (n > 0 && buf[n - 1] != '\n' && !std::feof(stdin)) {
            continue;
        }
        out.clear();
        handle_line(line, out);
        line.clear();
        if (!out.empty()) {
            if (std::fwrite(out.data(), 1, out.size(), stdout) != out.size() || std::fflush(stdout) != 0) {
                break;
            }
        }
    }
    return 0;
}
