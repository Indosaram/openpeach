---- MODULE ShareCasAndLocksTrace ----
EXTENDS Naturals, Sequences, TLC, Json, IOUtils

TracePath == IOEnv.TLA_TRACE_FILE
TraceLog == ndJsonDeserialize(TracePath)

VARIABLES
  idx,
  s3Exists,
  s3Etag,
  storeState,
  storeOpened,
  pendingWrites,
  takeoverActive,
  takeoverHolderAlive,
  traceValid,
  errorReason

vars == <<
  idx, s3Exists, s3Etag, storeState, storeOpened, pendingWrites,
  takeoverActive, takeoverHolderAlive, traceValid, errorReason
>>

Init ==
  /\ idx = 1
  /\ s3Exists = FALSE
  /\ s3Etag = ""
  /\ storeState = "init"
  /\ storeOpened = FALSE
  /\ pendingWrites = 0
  /\ takeoverActive = FALSE
  /\ takeoverHolderAlive = FALSE
  /\ traceValid = TRUE
  /\ errorReason = ""

ApplyEvent(ev) ==
  CASE ev.kind = "s3_get" ->
      /\ s3Exists' = ev.found
      /\ s3Etag' = IF "etag" \in DOMAIN ev THEN ev.etag ELSE ""
      /\ UNCHANGED <<storeState, storeOpened, pendingWrites, takeoverActive, takeoverHolderAlive>>
      /\ traceValid' = TRUE
      /\ errorReason' = ""
  [] ev.kind = "s3_put" ->
      LET hasIfMatch == ("ifMatch" \in DOMAIN ev /\ ev.ifMatch /= "")
          hasIfNoneMatch == ("ifNoneMatch" \in DOMAIN ev /\ ev.ifNoneMatch = "*")
          validConditional == (ev.existed /\ hasIfMatch) \/ (~ev.existed /\ hasIfNoneMatch)
      IN
      /\ s3Exists' = IF validConditional THEN TRUE ELSE s3Exists
      /\ s3Etag' = IF "newEtag" \in DOMAIN ev THEN ev.newEtag ELSE s3Etag
      /\ traceValid' = validConditional
      /\ errorReason' = IF validConditional THEN "" ELSE "unconditional_put_without_etag"
      /\ UNCHANGED <<storeState, storeOpened, pendingWrites, takeoverActive, takeoverHolderAlive>>
  [] ev.kind = "store_open" ->
      LET canOpen == (storeState /= "closed")
      IN
      /\ storeState' = IF canOpen THEN "open" ELSE storeState
      /\ storeOpened' = IF canOpen THEN TRUE ELSE storeOpened
      /\ traceValid' = canOpen
      /\ errorReason' = IF canOpen THEN "" ELSE "store_reopened_after_close"
      /\ UNCHANGED <<s3Exists, s3Etag, pendingWrites, takeoverActive, takeoverHolderAlive>>
  [] ev.kind = "store_enqueue_write" ->
      LET canWrite == (storeState = "open")
      IN
      /\ pendingWrites' = IF canWrite THEN pendingWrites + 1 ELSE pendingWrites
      /\ traceValid' = canWrite
      /\ errorReason' = IF canWrite THEN "" ELSE "enqueue_when_not_open"
      /\ UNCHANGED <<s3Exists, s3Etag, storeState, storeOpened, takeoverActive, takeoverHolderAlive>>
  [] ev.kind = "store_commit_write" ->
      LET canCommit == (pendingWrites > 0)
      IN
      /\ pendingWrites' = IF canCommit THEN pendingWrites - 1 ELSE pendingWrites
      /\ traceValid' = canCommit
      /\ errorReason' = IF canCommit THEN "" ELSE "commit_without_pending_write"
      /\ UNCHANGED <<s3Exists, s3Etag, storeState, storeOpened, takeoverActive, takeoverHolderAlive>>
  [] ev.kind = "store_flush_start" ->
      /\ storeState' = IF storeState = "open" THEN "flushing" ELSE storeState
      /\ traceValid' = (storeState = "open")
      /\ errorReason' = IF storeState = "open" THEN "" ELSE "flush_when_not_open"
      /\ UNCHANGED <<s3Exists, s3Etag, storeOpened, pendingWrites, takeoverActive, takeoverHolderAlive>>
  [] ev.kind = "store_flush_done" ->
      LET ok == (storeState = "flushing" /\ pendingWrites = 0)
      IN
      /\ storeState' = IF ok THEN "open" ELSE storeState
      /\ traceValid' = ok
      /\ errorReason' = IF ok THEN "" ELSE "flush_completed_with_pending_writes"
      /\ UNCHANGED <<s3Exists, s3Etag, storeOpened, pendingWrites, takeoverActive, takeoverHolderAlive>>
  [] ev.kind = "store_close" ->
      /\ storeState' = "closed"
      /\ storeOpened' = FALSE
      /\ traceValid' = TRUE
      /\ errorReason' = ""
      /\ UNCHANGED <<s3Exists, s3Etag, pendingWrites, takeoverActive, takeoverHolderAlive>>
  [] ev.kind = "takeover_acquire" ->
      /\ takeoverActive' = TRUE
      /\ takeoverHolderAlive' = TRUE
      /\ traceValid' = TRUE
      /\ errorReason' = ""
      /\ UNCHANGED <<s3Exists, s3Etag, storeState, storeOpened, pendingWrites>>
  [] ev.kind = "takeover_delete" ->
      LET ok == (~takeoverActive \/ ~takeoverHolderAlive \/ ("ownerRelease" \in DOMAIN ev /\ ev.ownerRelease))
      IN
      /\ takeoverActive' = FALSE
      /\ takeoverHolderAlive' = FALSE
      /\ traceValid' = ok
      /\ errorReason' = IF ok THEN "" ELSE "deleted_live_takeover_guard"
      /\ UNCHANGED <<s3Exists, s3Etag, storeState, storeOpened, pendingWrites>>
  [] OTHER ->
      /\ traceValid' = FALSE
      /\ errorReason' = "unknown_event_kind"
      /\ UNCHANGED <<s3Exists, s3Etag, storeState, storeOpened, pendingWrites, takeoverActive, takeoverHolderAlive>>

Next ==
  IF idx <= Len(TraceLog) /\ traceValid THEN
    /\ ApplyEvent(TraceLog[idx])
    /\ idx' = idx + 1
  ELSE
    UNCHANGED vars

Spec == Init /\ [][Next]_vars

TraceValid == traceValid

====
