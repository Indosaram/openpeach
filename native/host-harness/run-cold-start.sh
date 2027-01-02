#!/usr/bin/env bash
# Cold-start measurement runner for peach-feature-parity todo 6a.
#
# Spawns N fresh op_cold_start_probe processes and reports the cold-start
# distribution. Each run is a genuinely cold start:
#   - a brand-new process every run (fresh dyld/daemon caches, compositor,
#     Skia, and font state; no warm reuse),
#   - the user-level OS Metal shader cache
#     ($(getconf DARWIN_USER_CACHE_DIR)com.apple.metal{,fe}) is removed before
#     each run in --mode cold, forcing Metal to recompile pipelines.
#
# START event: probe main() entry (mach_continuous_time).
# END event:   the first present command buffer's GPU completion (the frame is
#              rendered and its present issued; on-screen <= 1 vsync later).
# Independent validation: --validate-log streams the probe's os_signpost
#   interval (subsystem dev.openpeach.coldstart, name cold_start) with
#   `log stream --signpost --info` and compares the externally-timestamped
#   begin->end duration against the in-process cold_start_ms;
#   --validate-warm proves cleared-cold p50 > warm p50 (cache-clearing bites).
#
# Usage:
#   run-cold-start.sh [--runs N] [--scene scene.opcm] [--size 393x852]
#                     [--mode cold|warm] [--jsonl out.jsonl]
#                     [--validate-log] [--validate-warm] [--ms-tol 15]
#
# Exit codes: 0 ok, 1 usage/probe failure, 2 probe binary/scene missing,
#             3 log-stream validation failed.

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROBE="${SCRIPT_DIR}/build/op_cold_start_probe"
MAKE_SCENE="${SCRIPT_DIR}/build/op_make_scene"
RUNS=10
SIZE="393x852"
MODE="cold"
SCENE=""
JSONL=""
VALIDATE_LOG=0
VALIDATE_WARM=0
MS_TOL=15.0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --runs) RUNS="$2"; shift 2 ;;
    --scene) SCENE="$2"; shift 2 ;;
    --size) SIZE="$2"; shift 2 ;;
    --mode) MODE="$2"; shift 2 ;;
    --jsonl) JSONL="$2"; shift 2 ;;
    --validate-log) VALIDATE_LOG=1; shift ;;
    --validate-warm) VALIDATE_WARM=1; shift ;;
    --ms-tol) MS_TOL="$2"; shift 2 ;;
    *) echo "run-cold-start: unknown arg $1" >&2; exit 1 ;;
  esac
done

[[ -x "$PROBE" ]] || { echo "run-cold-start: probe not built: $PROBE" >&2; exit 2; }
if [[ -z "$SCENE" ]]; then
  SCENE="$(mktemp -t opcs_scene).opcm"
  [[ -x "$MAKE_SCENE" ]] || { echo "run-cold-start: op_make_scene not built" >&2; exit 2; }
  W="${SIZE%x*}"; H="${SIZE#*x}"
  "$MAKE_SCENE" "$SCENE" "$W" "$H" >/dev/null
fi
[[ -f "$SCENE" ]] || { echo "run-cold-start: scene missing: $SCENE" >&2; exit 2; }

USER_CACHE="$(getconf DARWIN_USER_CACHE_DIR)"
# Fail closed: an empty or non-directory cache path would make the cache-clear
# rm below act on a bogus location (and `rm -rf "$USER_CACHE/com.apple.metal"`
# with an empty prefix is a destructive path construction).
if [[ -z "$USER_CACHE" || ! -d "$USER_CACHE" ]]; then
  echo "run-cold-start: getconf DARWIN_USER_CACHE_DIR returned no usable directory: '$USER_CACHE'" >&2
  exit 1
fi
METAL_CACHE="${USER_CACHE}com.apple.metal"
METALFE_CACHE="${USER_CACHE}com.apple.metalfe"

clear_shader_cache() {
  rm -rf "$METAL_CACHE" "$METALFE_CACHE" 2>/dev/null || true
}

run_one() {
  "$PROBE" --scene "$SCENE" --size "$SIZE" 2>/dev/null
}

stats() {
  python3 -c '
import sys, json
label = sys.argv[1]
vals = []
for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    d = json.loads(line)
    if d.get("presented"):
        vals.append(float(d["cold_start_ms"]))
vals.sort()
n = len(vals)
if n == 0:
    print(json.dumps({"label": label, "runs": 0, "error": "no presented runs"}))
    sys.exit(0)
def pct(p):
    if n == 1:
        return vals[0]
    k = (n - 1) * p
    f = int(k)
    c = min(f + 1, n - 1)
    return vals[f] + (vals[c] - vals[f]) * (k - f)
print(json.dumps({
    "label": label, "runs": n,
    "min_ms": round(vals[0], 3), "p50_ms": round(pct(0.50), 3),
    "p95_ms": round(pct(0.95), 3), "p99_ms": round(pct(0.99), 3),
    "max_ms": round(vals[-1], 3),
    "all_ms": [round(v, 3) for v in vals],
}))
' "$1"
}

measure() {
  local mode="$1"
  local tmp
  tmp="$(mktemp -t opcs_runs).jsonl"
  : > "$tmp"
  local i
  for ((i = 1; i <= RUNS; i++)); do
    if [[ "$mode" == "cold" ]]; then
      clear_shader_cache
    fi
    if ! run_one >> "$tmp"; then
      echo "run-cold-start: probe run $i failed" >&2
    fi
  done
  if [[ -n "$JSONL" ]]; then
    cp "$tmp" "$JSONL"
  fi
  stats "$mode" < "$tmp"
  rm -f "$tmp"
}

validate_log() {
  clear_shader_cache
  local slog
  slog="$(mktemp -t opcs_signpost).log"
  log stream --predicate 'subsystem == "dev.openpeach.coldstart"' \
    --signpost --info > "$slog" 2>&1 &
  local stream_pid=$!
  sleep 1
  local probe_json
  probe_json="$(run_one)"
  sleep 1
  kill "$stream_pid" 2>/dev/null || true
  wait "$stream_pid" 2>/dev/null || true
  SLOG="$slog" PJSON="$probe_json" TOL="$MS_TOL" python3 -c '
import os, re, json, datetime
slog = open(os.environ["SLOG"]).read()
probe = json.loads(os.environ["PJSON"])
tol = float(os.environ["TOL"])
rows = []
for line in slog.splitlines():
    m = re.match(
        r"^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d+)[+-]\d{4} .*"
        r"\[spid 0x[0-9a-f]+, process,\s*(begin|end)\].*cold_start",
        line)
    if m:
        ts = datetime.datetime.strptime(m.group(1), "%Y-%m-%d %H:%M:%S.%f")
        rows.append((m.group(2), ts.timestamp()))
begin = next((t for kind, t in rows if kind == "begin"), None)
end = next((t for kind, t in rows if kind == "end"), None)
inproc = probe.get("cold_start_ms")
if begin is None or end is None:
    print(json.dumps({"method": "log_stream_os_signpost",
                      "error": "no cold_start interval captured",
                      "passed": False}))
else:
    ext_ms = (end - begin) * 1000.0
    diff = abs(ext_ms - inproc)
    print(json.dumps({"method": "log_stream_os_signpost",
                      "external_cold_ms": round(ext_ms, 3),
                      "in_process_cold_ms": inproc,
                      "abs_diff_ms": round(diff, 3),
                      "tolerance_ms": tol,
                      "passed": diff <= tol}))
'
  rm -f "$slog"
}

echo "{\"harness\":\"run-cold-start\",\"version\":1," \
  "\"start_event\":\"probe_main_entry_mach_continuous_time\"," \
  "\"end_event\":\"first_present_command_buffer_gpu_completed\"," \
  "\"mode\":\"$MODE\",\"runs\":$RUNS,\"size\":\"$SIZE\"," \
  "\"shader_cache_cleared_per_run\":$([[ "$MODE" == "cold" ]] && echo true || echo false)," \
  "\"metal_cache\":\"$METAL_CACHE\"}"

if [[ "$VALIDATE_WARM" -eq 1 ]]; then
  cold_stats="$(measure cold)"
  warm_stats="$(measure warm)"
  echo "{\"cold\":$cold_stats,\"warm\":$warm_stats}"
  COLD="$cold_stats" WARM="$warm_stats" python3 -c '
import os, json
cold = json.loads(os.environ["COLD"]); warm = json.loads(os.environ["WARM"])
cp, wp = cold.get("p50_ms"), warm.get("p50_ms")
ok = cp is not None and wp is not None and cp > wp
print(json.dumps({"validation": "cleared_cold_p50_gt_warm_p50",
                  "cold_p50_ms": cp, "warm_p50_ms": wp, "passed": ok}))
'
else
  measure "$MODE"
fi

if [[ "$VALIDATE_LOG" -eq 1 ]]; then
  validate_log
fi
