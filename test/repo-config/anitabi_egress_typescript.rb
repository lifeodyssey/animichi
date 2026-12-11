# frozen_string_literal: true
# Minimal comment-aware TypeScript source scanner for
# `test/repo-config/anitabi-egress-ceiling.test.rb`: strips comments and quoted
# strings, extracts top-level function declarations / arrow bindings / function
# expressions (handling generics `<...>` and inline object return types), and
# counts identifier and call occurrences.
require_relative "anitabi_egress_schedule"

module AnitabiEgressCeiling
  # Comment-aware TypeScript scanner for top-level function bodies and calls.
  module TypeScriptSource
    TOKEN = %r{"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|//[^\n]*|/\*.*?\*/}m
    PAIRS = { "(" => ")", "[" => "]", "{" => "}", "<" => ">" }.freeze
    TYPE_PREFIX_KEYWORDS = %w[is asserts extends keyof typeof readonly infer unique new].freeze
    DECL_START = /\G(?:export|async|function|const|let|var|type|interface|class)\b/

    module_function

    def strip_comments(source)
      source.gsub(TOKEN) { |match| match.start_with?("//", "/*") ? match.gsub(/[^\n]/, " ") : match }
    end

    def strip_quoted_strings(code)
      code.gsub(TOKEN) { |match| match.start_with?('"', "'") ? '""' : match }
    end

    def functions(code)
      found = {}
      index = 0
      stmt_start = true
      while index < code.length
        index, saw_break = skip_ws_tracking_newline(code, index)
        break if index >= code.length

        stmt_start ||= saw_break
        parsed, next_index = stmt_start ? parse_top_level_function(code, index) : nil
        if parsed
          found[parsed[:name]] = { exported: parsed[:exported], body: parsed[:body] }
          index = next_index
          stmt_start = true
        else
          index, stmt_start = advance_top_level(code, index)
        end
      end
      found
    end

    def skip_ws_tracking_newline(code, index)
      match = code.match(/\G\s+/, index)
      return [index, false] unless match

      [match.end(0), match[0].include?("\n")]
    end

    def skip_ws(code, index)
      match = code.match(/\G\s+/, index)
      match ? match.end(0) : index
    end

    def advance_top_level(code, index)
      char = code[index]
      return [skip_string(code, index) + 1, false] if %w[" ' `].include?(char)
      return [skip_balanced(code, index, char, PAIRS[char]) + 1, char == "{"] if ["{", "(", "["].include?(char)
      return [index + 1, true] if char == ";"
      return [code.match(/\G[A-Za-z0-9_$]+/, index).end(0), false] if char.match?(/[A-Za-z0-9_$]/)

      [index + 1, false]
    end

    def parse_top_level_function(code, index)
      parse_function_decl(code, index) || parse_var_function(code, index)
    end

    def parse_function_decl(code, index)
      match = code.match(/\G(export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*/, index)
      return nil unless match

      body, next_index = parse_function_tail(code, match.end(0))
      return nil unless body

      [{ name: match[2], exported: !match[1].nil?, body: body }, next_index]
    end

    def parse_function_tail(code, cursor)
      cursor = skip_ws(code, skip_balanced(code, cursor, "<", ">") + 1) if code[cursor] == "<"
      return nil unless code[cursor] == "("

      paren_close = skip_balanced(code, cursor, "(", ")")
      body_open = find_body_open(code, paren_close + 1)
      return nil unless body_open

      body_close = skip_balanced(code, body_open, "{", "}")
      [code[(body_open + 1)...body_close], body_close + 1]
    end

    def parse_var_function(code, index)
      match = code.match(/\G(export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\b/, index)
      return nil unless match

      cursor = find_initializer(code, match.end(0))
      return nil unless cursor

      body, next_index = parse_rhs_function(code, skip_ws(code, cursor))
      return nil unless body

      [{ name: match[2], exported: !match[1].nil?, body: body }, next_index]
    end

    def parse_rhs_function(code, cursor)
      cursor = skip_ws(code, cursor + 5) if code.match?(/\Gasync(?=\s|\(|<)/, cursor)
      if (fn_match = code.match(/\Gfunction\b(?:\s+[A-Za-z_$][\w$]*)?\s*/, cursor))
        return parse_function_tail(code, fn_match.end(0))
      end

      parse_arrow_tail(code, cursor)
    end

    def parse_arrow_tail(code, cursor)
      arrow_end = match_arrow_header(code, cursor)
      return nil unless arrow_end

      body_start = skip_ws(code, arrow_end)
      if code[body_start] == "{"
        body_close = skip_balanced(code, body_start, "{", "}")
        return [code[(body_start + 1)...body_close], body_close + 1]
      end
      expr_end = find_expression_end(code, body_start)
      [code[body_start...expr_end], expr_end]
    end

    def match_arrow_header(code, cursor)
      if (single = code.match(/\G[A-Za-z_$][\w$]*\s*=>/, cursor))
        return single.end(0)
      end
      cursor = skip_ws(code, skip_balanced(code, cursor, "<", ">") + 1) if code[cursor] == "<"
      return nil unless code[cursor] == "("

      find_arrow_after_params(code, skip_balanced(code, cursor, "(", ")") + 1)
    end

    def find_initializer(code, index)
      index = skip_ws(code, index)
      return index + 1 if code[index] == "=" && !%w[== =>].include?(code[index, 2])
      return nil unless code[index] == ":"

      skip_type_until(code, index + 1, "=")
    end

    def find_arrow_after_params(code, index)
      index = skip_ws(code, index)
      return index + 2 if code[index, 2] == "=>"
      return nil unless code[index] == ":"

      skip_type_until(code, index + 1, "=>")
    end

    def skip_type_until(code, index, target)
      while index < code.length
        char = code[index]
        return nil if char == ";"
        return index + 2 if target == "=>" && code[index, 2] == "=>"
        return index + 1 if target == "=" && char == "=" && !%w[== =>].include?(code[index, 2])

        index = step_non_delimiter(code, index, char)
      end
      nil
    end

    def step_non_delimiter(code, index, char)
      return skip_string(code, index) + 1 if %w[" ' `].include?(char)
      return skip_balanced(code, index, char, PAIRS[char]) + 1 if PAIRS.key?(char)

      index + 1
    end

    def find_body_open(code, index)
      index = skip_ws(code, index)
      return index if code[index] == "{"
      return nil unless code[index] == ":"

      skip_return_type_to_body(code, index + 1)
    end

    def skip_return_type_to_body(code, index)
      expect_type = true
      while (index = skip_ws(code, index)) < code.length
        char = code[index]
        return nil if char == ";"
        return index if char == "{" && !expect_type

        index, expect_type = step_return_type(code, index, char)
      end
      raise Error, "unterminated TypeScript function signature"
    end

    def step_return_type(code, index, char)
      return [skip_balanced(code, index, char, PAIRS[char]) + 1, false] if PAIRS.key?(char)
      return [skip_string(code, index) + 1, false] if %w[" ' `].include?(char)
      return [index + 2, true] if code[index, 2] == "=>"
      return [index + 1, true] if %w[| & ? :].include?(char)
      return step_type_word(code, index) if char.match?(/[A-Za-z0-9_$]/)

      [index + 1, false]
    end

    def step_type_word(code, index)
      word = code.match(/\G[A-Za-z0-9_$]+/, index)[0]
      [index + word.length, TYPE_PREFIX_KEYWORDS.include?(word)]
    end

    def find_expression_end(code, index)
      while index < code.length
        char = code[index]
        return index if char == ";"
        return index if char == "\n" && code.match?(DECL_START, skip_ws(code, index))

        index = step_expression_char(code, index, char)
      end
      index
    end

    def step_expression_char(code, index, char)
      return skip_string(code, index) + 1 if %w[" ' `].include?(char)
      return skip_balanced(code, index, char, PAIRS[char]) + 1 if ["(", "[", "{"].include?(char)

      index + 1
    end

    def skip_balanced(code, index, open_char, close_char)
      depth = 0
      while index < code.length
        if %w[" ' `].include?(code[index])
          index = skip_string(code, index) + 1
          next
        end
        depth += 1 if code[index] == open_char
        depth -= 1 if code[index] == close_char && !(close_char == ">" && code[index - 1] == "=")
        return index if depth.zero?

        index += 1
      end
      raise Error, "unbalanced #{open_char}#{close_char} in TypeScript source"
    end

    def skip_string(code, index)
      quote = code[index]
      index += 1
      while index < code.length
        return index if code[index] == quote

        index = advance_string_char(code, index, quote)
      end
      raise Error, "unterminated string literal in TypeScript source"
    end

    def advance_string_char(code, index, quote)
      return index + 2 if code[index] == "\\"
      return skip_balanced(code, index + 1, "{", "}") + 1 if quote == "`" && code[index, 2] == "${"

      index + 1
    end

    def call_count(code, identifier)
      code.scan(/(?<![A-Za-z0-9_$.])#{Regexp.escape(identifier)}\s*\(/).length
    end

    def member_call_count(code, receiver, method)
      code.scan(/(?<![A-Za-z0-9_$.])#{Regexp.escape(receiver)}\s*\??\.\s*#{Regexp.escape(method)}\s*\(/).length
    end

    def identifier_count(code, identifier)
      code.scan(/(?<![A-Za-z0-9_$])#{Regexp.escape(identifier)}(?![A-Za-z0-9_$])/).length
    end
  end
end
