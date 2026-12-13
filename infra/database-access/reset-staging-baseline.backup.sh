# shellcheck shell=bash
# The staging reset's backup branch: lookup, reuse and creation. Sourced by
# reset-staging-baseline.sh, which owns the reads and the two transactions;
# reset-staging-baseline.backup-cases.sh drives it.
#
# The lookup is three-way, never two: "confirmed absent" and "could not determine" are not the
# same outcome. Bash disables errexit inside an `if` condition, so a `neonctl branches list`
# failure — a transient Neon API, network or auth error — or a response that is not a valid
# branch list used to exit `backup_exists` non-zero exactly as a confirmed absence does, and the
# reset proceeded to create a backup and drop the schema on a guess. Every failure of the lookup
# itself is therefore detected explicitly and refuses the reset before anything is created or
# dropped: the list command's exit status is captured rather than left to errexit, and the
# answer is validated in jq before it is read, slurped as the migration graph's manifests are
# (reset-staging-baseline.old-chain.sh) so that exactly one JSON document answers — zero bytes
# and whitespace slurp to zero documents, and a second document never rides behind a valid one.
# jq prints an explicit non-empty token, never the bare creation instant: `absent`, or
# `present:` ahead of it. Command substitution strips trailing newlines and drops NUL bytes, so
# a bare `created_at` of "\n" would read back as empty — indistinguishable from absence — and a
# timestamp with a trailing newline would be silently trimmed; the token means no malformed
# answer can ever downgrade to absence, and the instant itself is validated inside jq, anchored
# `\A` to `\z` so neither a newline nor a control character can stand within or beside it. Every
# entry must carry its name as a non-empty string, and the backup's name exactly once: a second
# matching entry is no reuse but an answer nothing here may interpret.
# `fail` runs outside every command substitution, where it ends the script rather than only the
# substitution's subshell.

BACKUP_CREATED_AT=""

# Validate `neonctl branches list --output json` on stdin and print `absent` or `present:<rfc3339>`.
# Anchoring `\A` to `\z` rejects control characters and newlines before command substitution can
# trim or drop them, and calendar bounds reject impossible dates on paths where Postgres never
# casts `created_at` (DROP_MARKER_SCHEMA=false).
parse_backup_lookup() {
  jq -sr --arg name "$BACKUP_NAME" '
    def rfc3339_re:
      "\\A(?<y>[0-9]{4})-(?<mo>[0-9]{2})-(?<d>[0-9]{2})T(?<h>[0-9]{2}):(?<mi>[0-9]{2}):(?<s>[0-9]{2})(?:\\.[0-9]+)?(?<tz>Z|[+-](?<tzh>[0-9]{2}):(?<tzm>[0-9]{2}))\\z";
    def is_leap($y): ($y % 4 == 0 and $y % 100 != 0) or ($y % 400 == 0);
    def days_in_month($y; $m):
      if $m == 2 then (if is_leap($y) then 29 else 28 end)
      elif ($m == 4 or $m == 6 or $m == 9 or $m == 11) then 30
      else 31 end;
    def valid_created_at:
      type == "string"
      and test(rfc3339_re)
      and (capture(rfc3339_re)
        | (.y | tonumber) as $y
        | (.mo | tonumber) as $mo
        | (.d | tonumber) as $d
        | (.h | tonumber) as $h
        | (.mi | tonumber) as $mi
        | (.s | tonumber) as $s
        | ($mo >= 1 and $mo <= 12)
        and ($d >= 1 and $d <= days_in_month($y; $mo))
        and ($h >= 0 and $h <= 23)
        and ($mi >= 0 and $mi <= 59)
        and ($s >= 0 and $s <= 59)
        and (.tz == "Z" or (
          ((.tzh | tonumber) >= 0 and (.tzh | tonumber) <= 23)
          and ((.tzm | tonumber) >= 0 and (.tzm | tonumber) <= 59)
        )));
    if length != 1 then error("branches list is not exactly one JSON document") else .[0] end
    | if type != "array" then error("branches list is not a JSON array")
      elif any(.[]; type != "object" or (.name | type) != "string" or (.name | length) == 0)
      then error("branches list holds an entry whose name is not a non-empty string")
      else [.[] | select(.name == $name)] as $matches
        | if ($matches | length) == 0 then "absent"
          elif ($matches | length) > 1 then error("branches list names the backup more than once")
          else $matches[0].created_at as $created
            | if ($created | valid_created_at | not)
              then error("the matching backup entry carries no valid created_at")
              else "present:" + $created end
          end
      end'
}

# One read of the project's branches, validated. Refuses the reset when the command fails or
# the answer is not exactly one valid branch list; otherwise sets BACKUP_CREATED_AT to the
# matching backup's creation instant, empty when no branch carries the backup's name.
read_backup_lookup() {
  local out rc=0 jqrc=0 lookup
  out="$(neonctl branches list --project-id "$PROJECT_ID" --output json)" || rc=$?
  [[ "$rc" -eq 0 ]] \
    || fail "refusing reset: cannot confirm whether $BACKUP_NAME exists: neonctl branches list exited $rc"
  lookup="$(parse_backup_lookup <<<"$out")" || jqrc=$?
  [[ "$jqrc" -eq 0 && -n "$lookup" ]] \
    || fail "refusing reset: cannot confirm whether $BACKUP_NAME exists: neonctl branches list answered no valid branch list"
  case "$lookup" in
    absent) BACKUP_CREATED_AT="" ;;
    present:?*) BACKUP_CREATED_AT="${lookup#present:}" ;;
    *) fail "refusing reset: cannot confirm whether $BACKUP_NAME exists: neonctl branches list answered no valid branch list" ;;
  esac
}

# Absent means confirmed absent: the lookup answered and no entry carried the backup's name.
# Every other failure of the lookup has already refused the reset inside read_backup_lookup.
backup_exists() {
  read_backup_lookup
  [[ -n "$BACKUP_CREATED_AT" ]]
}

# A backup a retried run finds is reused, but one taken before the marker schema's last write
# cannot give that write back: dropping the schema under it would be a one-way door (#1781).
MARKER_SCHEMA_LAST_WRITE="greatest((SELECT max(updated_at) FROM $MARKER_SCHEMA.marker),
  (SELECT max(created_at) FROM $MARKER_SCHEMA.ledger), (SELECT max(created_at) FROM $MARKER_SCHEMA.contract))"
backup_holds_marker() {
  [[ "$DROP_MARKER_SCHEMA" == true ]] || return 0
  [[ "$BACKUP_CREATED_AT" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?(Z|[+-][0-9]{2}:[0-9]{2})$ ]] \
    || fail "refusing reset: cannot read when $BACKUP_NAME was taken: $BACKUP_CREATED_AT"
  query_bool "SELECT '$BACKUP_CREATED_AT'::timestamptz >= $MARKER_SCHEMA_LAST_WRITE" \
    || fail "refusing reset: $BACKUP_NAME was taken at $BACKUP_CREATED_AT, before the $MARKER_SCHEMA writes it would have to restore"
}

ensure_backup() {
  if backup_exists; then backup_holds_marker; return; fi
  neonctl branches create --project-id "$PROJECT_ID" \
    --parent "$BRANCH_ID" --name "$BACKUP_NAME" --no-compute --output json >/dev/null
}
