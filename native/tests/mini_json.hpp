#pragma once

// A deliberately tiny JSON reader, just enough to read `tests/fixtures/can_vectors.json`
// without pulling a dependency into a QNX target. It is a test helper, not a product parser.

#include <cctype>
#include <cmath>
#include <cstdlib>
#include <map>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

namespace mini_json {

struct Value {
  enum class Type { Null, Bool, Number, String, Array, Object };

  Type type = Type::Null;
  bool boolean = false;
  double number = 0.0;
  std::string text;
  std::vector<Value> items;
  std::map<std::string, Value> fields;

  bool is_null() const { return type == Type::Null; }
  bool is_number() const { return type == Type::Number; }
  bool is_string() const { return type == Type::String; }
  bool is_array() const { return type == Type::Array; }
  bool is_object() const { return type == Type::Object; }

  const Value& at(const std::string& key) const {
    const auto found = fields.find(key);
    if (found == fields.end()) {
      throw std::runtime_error("missing JSON key \"" + key + "\"");
    }
    return found->second;
  }

  const Value& at(std::size_t index) const {
    if (index >= items.size()) {
      throw std::runtime_error("JSON index out of range");
    }
    return items[index];
  }

  std::size_t size() const { return items.size(); }

  double as_number() const {
    if (type != Type::Number) {
      throw std::runtime_error("JSON value is not a number");
    }
    return number;
  }

  std::string as_string() const {
    if (type != Type::String) {
      throw std::runtime_error("JSON value is not a string");
    }
    return text;
  }

  bool as_bool() const {
    if (type != Type::Bool) {
      throw std::runtime_error("JSON value is not a boolean");
    }
    return boolean;
  }
};

class Parser {
 public:
  explicit Parser(const std::string& text) : text_(text) {}

  Value parse_document() {
    skip_space();
    Value value = parse_value();
    skip_space();
    if (cursor_ != text_.size()) {
      throw std::runtime_error("trailing JSON content");
    }
    return value;
  }

 private:
  void skip_space() {
    while (cursor_ < text_.size() && std::isspace(static_cast<unsigned char>(text_[cursor_])) != 0) {
      ++cursor_;
    }
  }

  char peek() const {
    if (cursor_ >= text_.size()) {
      throw std::runtime_error("unexpected end of JSON");
    }
    return text_[cursor_];
  }

  void expect(char expected) {
    if (peek() != expected) {
      throw std::runtime_error(std::string("expected '") + expected + "' in JSON");
    }
    ++cursor_;
  }

  Value parse_value() {
    skip_space();
    const char current = peek();
    if (current == '{') {
      return parse_object();
    }
    if (current == '[') {
      return parse_array();
    }
    if (current == '"') {
      Value value;
      value.type = Value::Type::String;
      value.text = parse_string();
      return value;
    }
    if (current == 't' || current == 'f') {
      return parse_bool();
    }
    if (current == 'n') {
      consume_literal("null");
      return Value{};
    }
    return parse_number();
  }

  void consume_literal(const std::string& literal) {
    if (text_.compare(cursor_, literal.size(), literal) != 0) {
      throw std::runtime_error("unexpected literal in JSON");
    }
    cursor_ += literal.size();
  }

  Value parse_bool() {
    Value value;
    value.type = Value::Type::Bool;
    if (peek() == 't') {
      consume_literal("true");
      value.boolean = true;
    } else {
      consume_literal("false");
      value.boolean = false;
    }
    return value;
  }

  Value parse_number() {
    const std::size_t start = cursor_;
    while (cursor_ < text_.size()) {
      const char current = text_[cursor_];
      const bool is_numeric = std::isdigit(static_cast<unsigned char>(current)) != 0 ||
                              current == '-' || current == '+' || current == '.' ||
                              current == 'e' || current == 'E';
      if (!is_numeric) {
        break;
      }
      ++cursor_;
    }
    if (start == cursor_) {
      throw std::runtime_error("expected a JSON number");
    }
    Value value;
    value.type = Value::Type::Number;
    value.number = std::stod(text_.substr(start, cursor_ - start));
    return value;
  }

  std::string parse_string() {
    expect('"');
    std::string result;
    while (cursor_ < text_.size()) {
      const char current = text_[cursor_++];
      if (current == '"') {
        return result;
      }
      if (current != '\\') {
        result.push_back(current);
        continue;
      }
      const char escape = text_[cursor_++];
      switch (escape) {
        case 'n':
          result.push_back('\n');
          break;
        case 't':
          result.push_back('\t');
          break;
        case 'r':
          result.push_back('\r');
          break;
        case 'b':
          result.push_back('\b');
          break;
        case 'f':
          result.push_back('\f');
          break;
        case 'u': {
          const std::string hex = text_.substr(cursor_, 4);
          cursor_ += 4;
          const auto code = static_cast<unsigned long>(std::stoul(hex, nullptr, 16));
          if (code < 0x80) {
            result.push_back(static_cast<char>(code));
          } else {
            result.push_back('?');
          }
          break;
        }
        default:
          result.push_back(escape);
          break;
      }
    }
    throw std::runtime_error("unterminated JSON string");
  }

  Value parse_array() {
    expect('[');
    Value value;
    value.type = Value::Type::Array;
    skip_space();
    if (peek() == ']') {
      ++cursor_;
      return value;
    }
    while (true) {
      value.items.push_back(parse_value());
      skip_space();
      const char separator = peek();
      if (separator == ',') {
        ++cursor_;
        continue;
      }
      expect(']');
      return value;
    }
  }

  Value parse_object() {
    expect('{');
    Value value;
    value.type = Value::Type::Object;
    skip_space();
    if (peek() == '}') {
      ++cursor_;
      return value;
    }
    while (true) {
      skip_space();
      const std::string key = parse_string();
      skip_space();
      expect(':');
      value.fields.insert(std::make_pair(key, parse_value()));
      skip_space();
      const char separator = peek();
      if (separator == ',') {
        ++cursor_;
        continue;
      }
      expect('}');
      return value;
    }
  }

  const std::string& text_;
  std::size_t cursor_ = 0;
};

inline Value parse(const std::string& text) { return Parser(text).parse_document(); }

}  // namespace mini_json
