# frozen_string_literal: true
# Schedule parsing and rolling-window math for `anitabi-egress-ceiling.test.rb`:
# parses 5-field UTC cron expressions (fail-closed on unsupported syntax), reads
# `[triggers]` and `[*.triggers]` arrays from `workers/catalog/wrangler.toml`,
# and evaluates the worst doubly-closed rolling 60-minute window `[t, t + 60m]`
# across the 24-hour UTC day with midnight wrap-around (mod 1440).

module AnitabiEgressCeiling
  Error = Class.new(StandardError)

  WRANGLER_CONFIG = "workers/catalog/wrangler.toml"
  REQUIRED_TRIGGER_SECTIONS = %w[triggers env.staging.triggers env.production.triggers].freeze
  MINUTES_PER_DAY = 1440
  WINDOW_MINUTES = 60

  # Parses 5-field UTC cron expressions (`min hour * * *`) into sorted minutes
  # of day (0..1439); fails closed on unsupported syntax.
  module CronExpression
    module_function

    def minutes_of_day(expression)
      fields = expression.to_s.strip.split(/\s+/)
      raise Error, "unsupported cron syntax (expected 5 fields): #{expression.inspect}" unless fields.length == 5

      minute_field, hour_field, dom, month, dow = fields
      unless dom == "*" && month == "*" && dow == "*"
        raise Error, "unsupported cron syntax (day/month/weekday must be '*'): #{expression.inspect}"
      end

      minutes = parse_field(minute_field, 0, 59, expression)
      hours = parse_field(hour_field, 0, 23, expression)
      hours.product(minutes).map { |hour, minute| hour * 60 + minute }.uniq.sort
    end

    def parse_field(field, min, max, expression)
      field.split(",", -1).flat_map { |atom| parse_atom(atom, min, max, expression) }.uniq.sort
    end

    def parse_atom(atom, min, max, expression)
      case atom
      when "*" then (min..max).to_a
      when %r{\A\*/(\d+)\z} then stepped(min, max, Integer(Regexp.last_match(1), 10), expression)
      when /\A(\d+)\z/ then single_value(Integer(Regexp.last_match(1), 10), min, max, expression)
      when %r{\A(\d+)-(\d+)(?:/(\d+))?\z}
        range_values(Regexp.last_match(1), Regexp.last_match(2), Regexp.last_match(3), min, max, expression)
      else
        raise Error, "unsupported cron syntax in #{expression.inspect}: #{atom.inspect}"
      end
    end

    def single_value(value, min, max, expression)
      raise Error, "out-of-range cron value #{value} in #{expression.inspect}" unless value.between?(min, max)

      [value]
    end

    def range_values(start_raw, finish_raw, step_raw, min, max, expression)
      start_val = Integer(start_raw, 10)
      finish_val = Integer(finish_raw, 10)
      step = step_raw ? Integer(step_raw, 10) : 1
      unless start_val.between?(min, max) && finish_val.between?(min, max) && start_val <= finish_val
        raise Error, "invalid cron range #{start_raw}-#{finish_raw} in #{expression.inspect}"
      end
      stepped(start_val, finish_val, step, expression)
    end

    def stepped(start_val, finish_val, step, expression)
      raise Error, "invalid cron step #{step} in #{expression.inspect}" if step < 1

      start_val.step(finish_val, step).to_a
    end
  end

  # Reads `[triggers]` and `[*.triggers]` cron arrays directly from `wrangler.toml`.
  module WranglerTriggers
    QUOTED_OR_COMMENT = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|#[^\n]*/

    module_function

    def read(path)
      sections = parse_trigger_sections(File.read(path))
      missing = REQUIRED_TRIGGER_SECTIONS.reject { |name| sections.key?(name) }
      raise Error, "#{WRANGLER_CONFIG} missing trigger sections: #{missing.join(', ')}" unless missing.empty?

      incomplete = sections.select { |_, crons| crons.nil? }.keys
      raise Error, "#{WRANGLER_CONFIG} trigger sections without crons array: #{incomplete.join(', ')}" unless incomplete.empty?

      sections.flat_map { |section, crons| crons.map { |expression| { section: section, expression: expression } } }
    end

    def parse_trigger_sections(source)
      sections = {}
      current = nil
      pending = nil
      source.each_line do |raw_line|
        line = strip_toml_comment(raw_line).strip
        next if line.empty?

        if pending
          pending = append_array_line(pending, line, sections, current)
          next
        end
        current = update_section(line, current, sections)
        pending = start_crons_array(line, sections, current) if current
      end
      raise Error, "#{WRANGLER_CONFIG} has an unclosed crons array in [#{current}]" if pending

      sections
    end

    def strip_toml_comment(line)
      line.gsub(QUOTED_OR_COMMENT) { |token| token.start_with?("#") ? "" : token }
    end

    def update_section(line, current, sections)
      return nil if line.start_with?("[[")
      return current unless (match = line.match(/\A\[\s*([^\[\]]+?)\s*\]\z/))

      name = match[1]
      return nil unless name == "triggers" || name.end_with?(".triggers")

      sections[name] ||= nil
      name
    end

    def start_crons_array(line, sections, current)
      return nil unless (match = line.match(/\Acrons\s*=\s*(\[.*)\z/))

      append_array_line(+"", match[1], sections, current)
    end

    def append_array_line(buffer, fragment, sections, current)
      buffer << " " << fragment
      return buffer unless buffer.include?("]")

      sections[current] = parse_string_array(buffer, current)
      nil
    end

    def parse_string_array(raw, section)
      inner = raw.strip
      raise Error, "#{WRANGLER_CONFIG} malformed crons array in [#{section}]: #{raw}" unless inner.start_with?("[") && inner.end_with?("]")

      body = inner[1...-1].strip
      return [] if body.empty?

      items = body.scan(/"((?:\\.|[^"\\])*)"|'([^']*)'/).map { |double, single| double || single }
      remainder = body.gsub(/"(?:\\.|[^"\\])*"|'[^']*'/, "").gsub(/[\s,]+/, "")
      raise Error, "#{WRANGLER_CONFIG} non-string entry in [#{section}] crons: #{raw}" unless remainder.empty?

      items
    end
  end

  # Computes the worst doubly-closed rolling 60-minute window `[t, t + 60m]`
  # across a 24-hour UTC cycle (mod 1440).
  module RollingWindow
    WindowPeak = Struct.new(:start_minute, :end_minute, :works, :events, keyword_init: true) do
      def label
        "#{RollingWindow.format_minute(start_minute)}..#{RollingWindow.format_minute(end_minute)} UTC"
      end

      def breakdown
        events.map { |event| "#{RollingWindow.format_minute(event[:minute])} #{event[:cron]}=#{event[:works]}" }.join(" + ")
      end
    end

    module_function

    def worst(events)
      raise Error, "no scheduled firing events to evaluate" if events.empty?

      starts = events.map { |event| event[:minute] }.uniq.sort
      starts.map { |start_minute| peak_at(start_minute, events) }.max_by { |peak| [peak.works, -peak.start_minute] }
    end

    def peak_at(start_minute, events)
      in_window = events.select { |event| distance(start_minute, event[:minute]) <= WINDOW_MINUTES }
                        .sort_by { |event| [distance(start_minute, event[:minute]), event[:cron]] }
      WindowPeak.new(
        start_minute: start_minute,
        end_minute: (start_minute + WINDOW_MINUTES) % MINUTES_PER_DAY,
        works: in_window.sum { |event| event[:works] },
        events: in_window,
      )
    end

    def distance(start_minute, event_minute)
      (event_minute - start_minute) % MINUTES_PER_DAY
    end

    def format_minute(minute)
      format("%02d:%02d", minute / 60, minute % 60)
    end
  end
end
