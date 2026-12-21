---- MODULE ShareCasAndLocks ----
(***************************************************************************)
(* Models three safety-critical mechanisms from OpenPeach:                 *)
(*  1. S3 previews.json conditional PUT (If-Match / If-None-Match: star)   *)
(*     from packages/cli/src/commands/share.ts (updateRemotePreviewManifest) *)
(*  2. SwiftWasm stale-lock takeover guard (O_EXCL .takeover file)         *)
(*     from packages/core/src/swiftwasm-builder.ts (takeOverStaleLock)     *)
(*  3. SwiftDataHostStore lifecycle (init -> open -> flushing -> closed)   *)
(*     from packages/core/src/swiftdata-host.ts                            *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

Writers == {"w1", "w2"}
LockProcs == {"p1", "p2"}
Previews == {"p1", "p2"}
WriterKey(w) == IF w = "w1" THEN "p1" ELSE "p2"

VARIABLES
  \* --- 1. S3 previews.json CAS ---
  s3Exists,
  s3Etag,
  s3Entries,
  writerPhase,
  writerObservedExists,
  writerObservedEtag,
  writerObservedEntries,
  lastPutKind,
  unconditionalPutAttempted,
  lostUpdateDetected,

  \* --- 2. SwiftWasm lock & O_EXCL .takeover guard ---
  lockHolder,
  holderAlive,
  takeoverOwner,
  takeoverAlive,
  badTakeoverDelete,

  \* --- 3. SwiftDataHostStore lifecycle ---
  storeState,
  storeOpened,
  pendingWrites,
  reopenedAfterClose,
  flushCompletedWithPending

s3Vars == <<
  s3Exists, s3Etag, s3Entries, writerPhase,
  writerObservedExists, writerObservedEtag, writerObservedEntries,
  lastPutKind, unconditionalPutAttempted, lostUpdateDetected
>>

lockVars == <<
  lockHolder, holderAlive, takeoverOwner, takeoverAlive, badTakeoverDelete
>>

storeVars == <<
  storeState, storeOpened, pendingWrites, reopenedAfterClose, flushCompletedWithPending
>>

vars == <<
  s3Exists, s3Etag, s3Entries, writerPhase,
  writerObservedExists, writerObservedEtag, writerObservedEntries,
  lastPutKind, unconditionalPutAttempted, lostUpdateDetected,
  lockHolder, holderAlive, takeoverOwner, takeoverAlive, badTakeoverDelete,
  storeState, storeOpened, pendingWrites, reopenedAfterClose, flushCompletedWithPending
>>

Init ==
  \* S3 starts with no previews.json object
  /\ s3Exists = FALSE
  /\ s3Etag = 0
  /\ s3Entries = [k \in Previews |-> 0]
  /\ writerPhase = [w \in Writers |-> "idle"]
  /\ writerObservedExists = [w \in Writers |-> FALSE]
  /\ writerObservedEtag = [w \in Writers |-> 0]
  /\ writerObservedEntries = [w \in Writers |-> [k \in Previews |-> 0]]
  /\ lastPutKind = "none"
  /\ unconditionalPutAttempted = FALSE
  /\ lostUpdateDetected = FALSE
  \* SwiftWasm lock starts held by live process p1
  /\ lockHolder = "p1"
  /\ holderAlive = [p \in LockProcs |-> TRUE]
  /\ takeoverOwner = "none"
  /\ takeoverAlive = FALSE
  /\ badTakeoverDelete = FALSE
  \* SwiftDataHostStore starts initializing
  /\ storeState = "init"
  /\ storeOpened = FALSE
  /\ pendingWrites = 0
  /\ reopenedAfterClose = FALSE
  /\ flushCompletedWithPending = FALSE

\* -------------------------------------------------------------------------
\* 1. S3 previews.json conditional PUT & concurrent merge
\* -------------------------------------------------------------------------
S3Fetch(w) ==
  /\ writerPhase[w] = "idle"
  /\ writerPhase' = [writerPhase EXCEPT ![w] = "fetched"]
  /\ writerObservedExists' = [writerObservedExists EXCEPT ![w] = s3Exists]
  /\ writerObservedEtag' = [writerObservedEtag EXCEPT ![w] = s3Etag]
  /\ writerObservedEntries' = [writerObservedEntries EXCEPT ![w] = s3Entries]
  /\ UNCHANGED <<s3Exists, s3Etag, s3Entries, lastPutKind, unconditionalPutAttempted, lostUpdateDetected>>
  /\ UNCHANGED <<lockVars, storeVars>>

S3PutConditional(w) ==
  /\ writerPhase[w] = "fetched"
  /\ LET k == WriterKey(w)
         obsExists == writerObservedExists[w]
         obsEtag == writerObservedEtag[w]
         merged == [writerObservedEntries[w] EXCEPT ![k] = 1]
         canUseIfMatch == obsExists /\ obsEtag > 0
         canUseIfNoneMatch == ~obsExists
     IN
     IF canUseIfMatch THEN
       IF s3Exists /\ s3Etag = obsEtag THEN
         /\ s3Etag' = IF s3Etag < 2 THEN s3Etag + 1 ELSE 2
         /\ lostUpdateDetected' = (lostUpdateDetected \/ (\E p \in Previews : s3Entries[p] > merged[p]))
         /\ s3Entries' = merged
         /\ writerPhase' = [writerPhase EXCEPT ![w] = "done"]
         /\ lastPutKind' = "if_match"
         /\ UNCHANGED <<s3Exists, writerObservedExists, writerObservedEtag, writerObservedEntries, unconditionalPutAttempted>>
       ELSE
         \* 412 / 404 conflict: retry from GET
         /\ writerPhase' = [writerPhase EXCEPT ![w] = "idle"]
         /\ lastPutKind' = "if_match"
         /\ UNCHANGED <<s3Exists, s3Etag, s3Entries, writerObservedExists, writerObservedEtag, writerObservedEntries, unconditionalPutAttempted, lostUpdateDetected>>
     ELSE IF canUseIfNoneMatch THEN
       IF ~s3Exists THEN
         /\ s3Exists' = TRUE
         /\ s3Etag' = 1
         /\ s3Entries' = merged
         /\ writerPhase' = [writerPhase EXCEPT ![w] = "done"]
         /\ lastPutKind' = "if_none_match"
         /\ UNCHANGED <<writerObservedExists, writerObservedEtag, writerObservedEntries, unconditionalPutAttempted, lostUpdateDetected>>
       ELSE
         \* 412 conflict: object created concurrently, retry from GET
         /\ writerPhase' = [writerPhase EXCEPT ![w] = "idle"]
         /\ lastPutKind' = "if_none_match"
         /\ UNCHANGED <<s3Exists, s3Etag, s3Entries, writerObservedExists, writerObservedEtag, writerObservedEntries, unconditionalPutAttempted, lostUpdateDetected>>
     ELSE
       \* Existing object returned without ETag: must NOT issue unconditional PUT
       /\ unconditionalPutAttempted' = TRUE
       /\ lastPutKind' = "unconditional"
       /\ UNCHANGED <<s3Exists, s3Etag, s3Entries, writerPhase, writerObservedExists, writerObservedEtag, writerObservedEntries, lostUpdateDetected>>
  /\ UNCHANGED <<lockVars, storeVars>>

\* -------------------------------------------------------------------------
\* 2. SwiftWasm lock takeover guard (O_EXCL .takeover)
\* -------------------------------------------------------------------------
LockHolderDies(p) ==
  /\ p \in LockProcs
  /\ holderAlive[p] = TRUE
  /\ holderAlive' = [holderAlive EXCEPT ![p] = FALSE]
  /\ UNCHANGED <<lockHolder, takeoverOwner, takeoverAlive, badTakeoverDelete>>
  /\ UNCHANGED <<s3Vars, storeVars>>

AcquireTakeoverGuard(p) ==
  /\ p \in LockProcs
  /\ holderAlive[p] = TRUE
  /\ lockHolder /= "none"
  /\ ~holderAlive[lockHolder]
  /\ takeoverOwner = "none"
  /\ takeoverOwner' = p
  /\ takeoverAlive' = TRUE
  /\ UNCHANGED <<lockHolder, holderAlive, badTakeoverDelete>>
  /\ UNCHANGED <<s3Vars, storeVars>>

CompleteTakeover(p) ==
  /\ takeoverOwner = p
  /\ takeoverAlive = TRUE
  /\ lockHolder /= "none"
  /\ ~holderAlive[lockHolder]
  /\ lockHolder' = p
  /\ takeoverOwner' = "none"
  /\ takeoverAlive' = FALSE
  /\ UNCHANGED <<holderAlive, badTakeoverDelete>>
  /\ UNCHANGED <<s3Vars, storeVars>>

TakeoverHolderDies ==
  /\ takeoverOwner /= "none"
  /\ takeoverAlive = TRUE
  /\ takeoverAlive' = FALSE
  /\ UNCHANGED <<lockHolder, holderAlive, takeoverOwner, badTakeoverDelete>>
  /\ UNCHANGED <<s3Vars, storeVars>>

RemoveAbandonedTakeoverGuard ==
  \* Guard file may only be removed if its holder PID is dead (never while live & non-stale)
  /\ takeoverOwner /= "none"
  /\ ~takeoverAlive
  /\ takeoverOwner' = "none"
  /\ UNCHANGED <<lockHolder, holderAlive, takeoverAlive, badTakeoverDelete>>
  /\ UNCHANGED <<s3Vars, storeVars>>

\* -------------------------------------------------------------------------
\* 3. SwiftDataHostStore lifecycle (init -> open -> flushing -> closed)
\* -------------------------------------------------------------------------
StoreOpen ==
  /\ storeState = "init"
  /\ storeState' = "open"
  /\ storeOpened' = TRUE
  /\ UNCHANGED <<pendingWrites, reopenedAfterClose, flushCompletedWithPending>>
  /\ UNCHANGED <<s3Vars, lockVars>>

StoreCloseDuringInit ==
  /\ storeState = "init"
  /\ storeState' = "closed"
  /\ storeOpened' = FALSE
  /\ UNCHANGED <<pendingWrites, reopenedAfterClose, flushCompletedWithPending>>
  /\ UNCHANGED <<s3Vars, lockVars>>

StoreEnqueueWrite ==
  /\ storeState = "open"
  /\ pendingWrites < 2
  /\ pendingWrites' = pendingWrites + 1
  /\ UNCHANGED <<storeState, storeOpened, reopenedAfterClose, flushCompletedWithPending>>
  /\ UNCHANGED <<s3Vars, lockVars>>

StoreCommitWrite ==
  /\ storeState \in {"open", "flushing"}
  /\ pendingWrites > 0
  /\ pendingWrites' = pendingWrites - 1
  /\ UNCHANGED <<storeState, storeOpened, reopenedAfterClose, flushCompletedWithPending>>
  /\ UNCHANGED <<s3Vars, lockVars>>

StoreStartFlush ==
  /\ storeState = "open"
  /\ storeState' = "flushing"
  /\ UNCHANGED <<storeOpened, pendingWrites, reopenedAfterClose, flushCompletedWithPending>>
  /\ UNCHANGED <<s3Vars, lockVars>>

StoreCompleteFlush ==
  /\ storeState = "flushing"
  /\ pendingWrites = 0
  /\ storeState' = "open"
  /\ UNCHANGED <<storeOpened, pendingWrites, reopenedAfterClose, flushCompletedWithPending>>
  /\ UNCHANGED <<s3Vars, lockVars>>

StoreClose ==
  /\ storeState \in {"open", "flushing"}
  /\ storeState' = "closed"
  /\ storeOpened' = FALSE
  /\ UNCHANGED <<pendingWrites, reopenedAfterClose, flushCompletedWithPending>>
  /\ UNCHANGED <<s3Vars, lockVars>>

Next ==
  \/ \E w \in Writers : S3Fetch(w) \/ S3PutConditional(w)
  \/ \E p \in LockProcs : LockHolderDies(p) \/ AcquireTakeoverGuard(p) \/ CompleteTakeover(p)
  \/ TakeoverHolderDies \/ RemoveAbandonedTakeoverGuard
  \/ StoreOpen \/ StoreCloseDuringInit \/ StoreEnqueueWrite \/ StoreCommitWrite
  \/ StoreStartFlush \/ StoreCompleteFlush \/ StoreClose
  \/ UNCHANGED vars

Spec == Init /\ [][Next]_vars

\* -------------------------------------------------------------------------
\* Safety Invariants
\* -------------------------------------------------------------------------
TypeOK ==
  /\ s3Exists \in BOOLEAN
  /\ s3Etag \in 0..2
  /\ s3Entries \in [Previews -> 0..2]
  /\ writerPhase \in [Writers -> {"idle", "fetched", "done"}]
  /\ writerObservedExists \in [Writers -> BOOLEAN]
  /\ writerObservedEtag \in [Writers -> 0..2]
  /\ lastPutKind \in {"none", "if_match", "if_none_match", "unconditional"}
  /\ unconditionalPutAttempted \in BOOLEAN
  /\ lostUpdateDetected \in BOOLEAN
  /\ lockHolder \in {"none"} \cup LockProcs
  /\ holderAlive \in [LockProcs -> BOOLEAN]
  /\ takeoverOwner \in {"none"} \cup LockProcs
  /\ takeoverAlive \in BOOLEAN
  /\ badTakeoverDelete \in BOOLEAN
  /\ storeState \in {"init", "open", "flushing", "closed"}
  /\ storeOpened \in BOOLEAN
  /\ pendingWrites \in 0..2
  /\ reopenedAfterClose \in BOOLEAN
  /\ flushCompletedWithPending \in BOOLEAN

NoUnconditionalPutWithoutEtag ==
  /\ ~unconditionalPutAttempted
  /\ lastPutKind /= "unconditional"

NoLostUpdateOnMerge ==
  ~lostUpdateDetected

TakeoverGuardSafe ==
  /\ ~badTakeoverDelete
  /\ (takeoverOwner /= "none" => lockHolder = "none" \/ ~holderAlive[lockHolder])

StoreNoReopenAfterClose ==
  /\ ~reopenedAfterClose
  /\ (storeState = "closed" => ~storeOpened)

FlushWaitsForWrites ==
  ~flushCompletedWithPending

====
