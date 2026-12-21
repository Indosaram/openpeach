---- MODULE RebuildAndStreaming ----
(***************************************************************************)
(* Models two safety-critical OpenPeach subsystems:                        *)
(*  1. createRebuildScheduler (packages/cli/src/rebuild-scheduler.ts)      *)
(*     - Mutual exclusion: at most 1 build in flight                       *)
(*     - Coalescing: N concurrent requests coalesce into at most 1         *)
(*       follow-up build with the latest reason                            *)
(*     - Drain termination: once no new requests arrive, running drains    *)
(*       to FALSE                                                          *)
(*  2. WebSocket scene streaming (packages/streaming/src/protocol.ts &     *)
(*     packages/streaming/src/playout.ts)                                  *)
(*     - Strictly monotonic sequence numbers on emitted frames             *)
(*     - After reconnect/resync, client requires a keyframe before         *)
(*       applying incremental diff frames                                  *)
(*     - Delivered playout sequence is non-decreasing                      *)
(***************************************************************************)
EXTENDS Naturals

MaxRequests == 3
MaxSeq == 4

VARIABLES
  \* --- 1. createRebuildScheduler ---
  running,
  inFlight,
  maxInFlight,
  activeReason,
  pendingReason,
  nextReqId,
  completedBuilds,
  lastCompletedReason,

  \* --- 2. WebSocket scene streaming & reconnect/resync ---
  serverSeq,
  clientLastSeq,
  clientNeedsKeyframe,
  seqMonotonicViolated,
  resyncOrderViolated

schedVars == <<
  running, inFlight, maxInFlight, activeReason, pendingReason,
  nextReqId, completedBuilds, lastCompletedReason
>>

streamVars == <<
  serverSeq, clientLastSeq, clientNeedsKeyframe,
  seqMonotonicViolated, resyncOrderViolated
>>

vars == <<
  running, inFlight, maxInFlight, activeReason, pendingReason,
  nextReqId, completedBuilds, lastCompletedReason,
  serverSeq, clientLastSeq, clientNeedsKeyframe,
  seqMonotonicViolated, resyncOrderViolated
>>

Init ==
  /\ running = FALSE
  /\ inFlight = 0
  /\ maxInFlight = 0
  /\ activeReason = 0
  /\ pendingReason = 0
  /\ nextReqId = 1
  /\ completedBuilds = 0
  /\ lastCompletedReason = 0
  /\ serverSeq = 0
  /\ clientLastSeq = 0
  /\ clientNeedsKeyframe = TRUE
  /\ seqMonotonicViolated = FALSE
  /\ resyncOrderViolated = FALSE

\* -------------------------------------------------------------------------
\* 1. createRebuildScheduler actions
\* -------------------------------------------------------------------------
RequestRebuild ==
  /\ nextReqId <= MaxRequests
  /\ LET req == nextReqId
     IN
     IF running THEN
       /\ pendingReason' = req
       /\ nextReqId' = req + 1
       /\ UNCHANGED <<running, inFlight, maxInFlight, activeReason, completedBuilds, lastCompletedReason>>
     ELSE
       /\ running' = TRUE
       /\ inFlight' = inFlight + 1
       /\ maxInFlight' = IF inFlight + 1 > maxInFlight THEN inFlight + 1 ELSE maxInFlight
       /\ activeReason' = req
       /\ pendingReason' = 0
       /\ nextReqId' = req + 1
       /\ UNCHANGED <<completedBuilds, lastCompletedReason>>
  /\ UNCHANGED streamVars

FinishCurrentBuild ==
  /\ running = TRUE
  /\ inFlight = 1
  /\ completedBuilds' = completedBuilds + 1
  /\ lastCompletedReason' = activeReason
  /\ IF pendingReason > 0 THEN
       \* Immediately drain coalesced follow-up build with latest reason
       /\ activeReason' = pendingReason
       /\ pendingReason' = 0
       /\ UNCHANGED <<running, inFlight, maxInFlight, nextReqId>>
     ELSE
       /\ running' = FALSE
       /\ inFlight' = 0
       /\ activeReason' = 0
       /\ UNCHANGED <<maxInFlight, pendingReason, nextReqId>>
  /\ UNCHANGED streamVars

\* -------------------------------------------------------------------------
\* 2. WebSocket scene streaming & reconnect/resync actions
\* -------------------------------------------------------------------------
EmitKeyframe ==
  /\ serverSeq < MaxSeq
  /\ LET nextSeq == serverSeq + 1
     IN
     /\ serverSeq' = nextSeq
     /\ seqMonotonicViolated' = (seqMonotonicViolated \/ (nextSeq <= clientLastSeq))
     /\ clientLastSeq' = nextSeq
     /\ clientNeedsKeyframe' = FALSE
     /\ UNCHANGED resyncOrderViolated
  /\ UNCHANGED schedVars

EmitDiff ==
  /\ serverSeq < MaxSeq
  /\ ~clientNeedsKeyframe
  /\ LET nextSeq == serverSeq + 1
     IN
     /\ serverSeq' = nextSeq
     /\ seqMonotonicViolated' = (seqMonotonicViolated \/ (nextSeq <= clientLastSeq))
     /\ resyncOrderViolated' = (resyncOrderViolated \/ clientNeedsKeyframe)
     /\ clientLastSeq' = nextSeq
     /\ UNCHANGED clientNeedsKeyframe
  /\ UNCHANGED schedVars

ClientReconnect ==
  /\ ~clientNeedsKeyframe
  /\ clientNeedsKeyframe' = TRUE
  /\ UNCHANGED <<serverSeq, clientLastSeq, seqMonotonicViolated, resyncOrderViolated>>
  /\ UNCHANGED schedVars

Next ==
  \/ RequestRebuild
  \/ FinishCurrentBuild
  \/ EmitKeyframe
  \/ EmitDiff
  \/ ClientReconnect
  \/ UNCHANGED vars

Spec == Init /\ [][Next]_vars

\* -------------------------------------------------------------------------
\* Safety Invariants
\* -------------------------------------------------------------------------
TypeOK ==
  /\ running \in BOOLEAN
  /\ inFlight \in 0..2
  /\ maxInFlight \in 0..2
  /\ activeReason \in 0..MaxRequests
  /\ pendingReason \in 0..MaxRequests
  /\ nextReqId \in 1..(MaxRequests + 1)
  /\ completedBuilds \in 0..MaxRequests
  /\ lastCompletedReason \in 0..MaxRequests
  /\ serverSeq \in 0..MaxSeq
  /\ clientLastSeq \in 0..MaxSeq
  /\ clientNeedsKeyframe \in BOOLEAN
  /\ seqMonotonicViolated \in BOOLEAN
  /\ resyncOrderViolated \in BOOLEAN

RebuildMutualExclusion ==
  /\ inFlight <= 1
  /\ maxInFlight <= 1
  /\ (running <=> inFlight = 1)

RebuildBoundCoalesced ==
  completedBuilds <= nextReqId - 1

RebuildDrainConsistency ==
  (~running => pendingReason = 0 /\ activeReason = 0)

StreamSeqMonotonic ==
  /\ ~seqMonotonicViolated
  /\ clientLastSeq <= serverSeq

StreamResyncOrder ==
  ~resyncOrderViolated

====
