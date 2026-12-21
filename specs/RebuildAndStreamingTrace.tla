---- MODULE RebuildAndStreamingTrace ----
EXTENDS Naturals, Sequences, TLC, Json, IOUtils

TracePath == IOEnv.TLA_TRACE_FILE
TraceLog == ndJsonDeserialize(TracePath)

VARIABLES
  idx,
  inFlight,
  pendingReason,
  lastSeq,
  needsKeyframe,
  traceValid,
  errorReason

vars == <<idx, inFlight, pendingReason, lastSeq, needsKeyframe, traceValid, errorReason>>

Init ==
  /\ idx = 1
  /\ inFlight = 0
  /\ pendingReason = ""
  /\ lastSeq = 0
  /\ needsKeyframe = TRUE
  /\ traceValid = TRUE
  /\ errorReason = ""

ApplyEvent(ev) ==
  CASE ev.kind = "build_request" ->
      /\ pendingReason' = IF inFlight > 0 THEN ev.reason ELSE pendingReason
      /\ traceValid' = TRUE
      /\ errorReason' = ""
      /\ UNCHANGED <<inFlight, lastSeq, needsKeyframe>>
  [] ev.kind = "build_start" ->
      LET nextInFlight == inFlight + 1
          ok == (nextInFlight <= 1)
      IN
      /\ inFlight' = nextInFlight
      /\ pendingReason' = ""
      /\ traceValid' = ok
      /\ errorReason' = IF ok THEN "" ELSE "overlapping_concurrent_rebuilds"
      /\ UNCHANGED <<lastSeq, needsKeyframe>>
  [] ev.kind = "build_end" ->
      LET ok == (inFlight > 0)
      IN
      /\ inFlight' = IF ok THEN inFlight - 1 ELSE 0
      /\ traceValid' = ok
      /\ errorReason' = IF ok THEN "" ELSE "build_end_without_start"
      /\ UNCHANGED <<pendingReason, lastSeq, needsKeyframe>>
  [] ev.kind = "stream_frame" ->
      LET seqOk == (ev.seq > lastSeq)
          resyncOk == (~needsKeyframe \/ ev.isKeyframe)
          ok == seqOk /\ resyncOk
      IN
      /\ lastSeq' = ev.seq
      /\ needsKeyframe' = IF ev.isKeyframe THEN FALSE ELSE needsKeyframe
      /\ traceValid' = ok
      /\ errorReason' = IF ~seqOk THEN "non_monotonic_seq"
                        ELSE IF ~resyncOk THEN "diff_before_keyframe"
                        ELSE ""
      /\ UNCHANGED <<inFlight, pendingReason>>
  [] ev.kind = "stream_reconnect" ->
      /\ needsKeyframe' = TRUE
      /\ traceValid' = TRUE
      /\ errorReason' = ""
      /\ UNCHANGED <<inFlight, pendingReason, lastSeq>>
  [] OTHER ->
      /\ traceValid' = FALSE
      /\ errorReason' = "unknown_event_kind"
      /\ UNCHANGED <<inFlight, pendingReason, lastSeq, needsKeyframe>>

Next ==
  IF idx <= Len(TraceLog) /\ traceValid THEN
    /\ ApplyEvent(TraceLog[idx])
    /\ idx' = idx + 1
  ELSE
    UNCHANGED vars

Spec == Init /\ [][Next]_vars

TraceValid == traceValid

====
