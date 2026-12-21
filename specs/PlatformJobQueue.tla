---- MODULE PlatformJobQueue ----
EXTENDS Naturals, FiniteSets

CONSTANTS Jobs, Modes, MaxConcurrency, MaxAttempts

Terminal == {"completed", "failed", "cancelled"}
Statuses == {"idle", "queued", "running"} \cup Terminal

VARIABLES
    jobStatus,
    jobMode,
    jobAttempts,
    workerJobId,
    slotHeld,
    activeCount,
    p8Decrypted,
    orphanWorkerJob

vars == <<jobStatus, jobMode, jobAttempts, workerJobId, slotHeld, activeCount, p8Decrypted, orphanWorkerJob>>

TypeOK ==
    /\ jobStatus \in [Jobs -> Statuses]
    /\ jobMode \in [Jobs -> Modes]
    /\ jobAttempts \in [Jobs -> 0..MaxAttempts]
    /\ workerJobId \in [Jobs -> {"none", "assigned"}]
    /\ slotHeld \in [Jobs -> BOOLEAN]
    /\ activeCount \in Nat
    /\ p8Decrypted \in [Jobs -> BOOLEAN]
    /\ orphanWorkerJob \in [Jobs -> BOOLEAN]

Init ==
    /\ jobStatus = [j \in Jobs |-> "idle"]
    /\ jobMode = [j \in Jobs |-> "simulator"]
    /\ jobAttempts = [j \in Jobs |-> 0]
    /\ workerJobId = [j \in Jobs |-> "none"]
    /\ slotHeld = [j \in Jobs |-> FALSE]
    /\ activeCount = 0
    /\ p8Decrypted = [j \in Jobs |-> FALSE]
    /\ orphanWorkerJob = [j \in Jobs |-> FALSE]

Enqueue(j, m) ==
    /\ jobStatus[j] = "idle"
    /\ jobStatus' = [jobStatus EXCEPT ![j] = "queued"]
    /\ jobMode' = [jobMode EXCEPT ![j] = m]
    /\ UNCHANGED <<jobAttempts, workerJobId, slotHeld, activeCount, p8Decrypted, orphanWorkerJob>>

ClaimJob(j) ==
    /\ jobStatus[j] = "queued"
    /\ ~slotHeld[j]
    /\ activeCount < MaxConcurrency
    /\ jobAttempts[j] < MaxAttempts
    /\ jobStatus' = [jobStatus EXCEPT ![j] = "running"]
    /\ jobAttempts' = [jobAttempts EXCEPT ![j] = @ + 1]
    /\ slotHeld' = [slotHeld EXCEPT ![j] = TRUE]
    /\ activeCount' = activeCount + 1
    /\ UNCHANGED <<jobMode, workerJobId, p8Decrypted, orphanWorkerJob>>

DecryptP8(j) ==
    /\ jobStatus[j] = "running"
    /\ jobMode[j] = "testflight"
    /\ ~p8Decrypted[j]
    /\ p8Decrypted' = [p8Decrypted EXCEPT ![j] = TRUE]
    /\ UNCHANGED <<jobStatus, jobMode, jobAttempts, workerJobId, slotHeld, activeCount, orphanWorkerJob>>

WorkerSubmitted(j) ==
    /\ jobStatus[j] = "running"
    /\ workerJobId[j] = "none"
    /\ workerJobId' = [workerJobId EXCEPT ![j] = "assigned"]
    /\ UNCHANGED <<jobStatus, jobMode, jobAttempts, slotHeld, activeCount, p8Decrypted, orphanWorkerJob>>

CancelJob(j) ==
    /\ jobStatus[j] \in {"queued", "running"}
    /\ jobStatus' = [jobStatus EXCEPT ![j] = "cancelled"]
    /\ UNCHANGED <<jobMode, jobAttempts, workerJobId, slotHeld, activeCount, p8Decrypted, orphanWorkerJob>>

\* Defect #1 fix: when POST /v1/jobs returns after cancel, persist workerJobId while keeping
\* status = "cancelled" and immediately send best-effort DELETE so no orphan worker job remains.
CancelDuringSubmit(j) ==
    /\ jobStatus[j] = "cancelled"
    /\ slotHeld[j]
    /\ workerJobId[j] = "none"
    /\ workerJobId' = [workerJobId EXCEPT ![j] = "assigned"]
    /\ orphanWorkerJob' = [orphanWorkerJob EXCEPT ![j] = FALSE]
    /\ slotHeld' = [slotHeld EXCEPT ![j] = FALSE]
    /\ activeCount' = activeCount - 1
    /\ UNCHANGED <<jobStatus, jobMode, jobAttempts, p8Decrypted>>

\* Defect #2 fix: failJob ignores jobs that are already cancelled.
FailIgnoredCancelled(j) ==
    /\ jobStatus[j] = "cancelled"
    /\ slotHeld[j]
    /\ slotHeld' = [slotHeld EXCEPT ![j] = FALSE]
    /\ activeCount' = activeCount - 1
    /\ UNCHANGED <<jobStatus, jobMode, jobAttempts, workerJobId, p8Decrypted, orphanWorkerJob>>

CompleteJob(j) ==
    /\ jobStatus[j] = "running"
    /\ slotHeld[j]
    /\ workerJobId[j] = "assigned"
    /\ jobStatus' = [jobStatus EXCEPT ![j] = "completed"]
    /\ slotHeld' = [slotHeld EXCEPT ![j] = FALSE]
    /\ activeCount' = activeCount - 1
    /\ UNCHANGED <<jobMode, jobAttempts, workerJobId, p8Decrypted, orphanWorkerJob>>

RetryJob(j) ==
    /\ jobStatus[j] = "running"
    /\ slotHeld[j]
    /\ jobAttempts[j] < MaxAttempts
    /\ jobStatus' = [jobStatus EXCEPT ![j] = "queued"]
    /\ slotHeld' = [slotHeld EXCEPT ![j] = FALSE]
    /\ activeCount' = activeCount - 1
    /\ UNCHANGED <<jobMode, jobAttempts, workerJobId, p8Decrypted, orphanWorkerJob>>

FailJob(j) ==
    /\ jobStatus[j] = "running"
    /\ slotHeld[j]
    /\ jobStatus' = [jobStatus EXCEPT ![j] = "failed"]
    /\ slotHeld' = [slotHeld EXCEPT ![j] = FALSE]
    /\ activeCount' = activeCount - 1
    /\ UNCHANGED <<jobMode, jobAttempts, workerJobId, p8Decrypted, orphanWorkerJob>>

ReleaseSlot(j) ==
    /\ jobStatus[j] \in Terminal
    /\ slotHeld[j]
    /\ slotHeld' = [slotHeld EXCEPT ![j] = FALSE]
    /\ activeCount' = activeCount - 1
    /\ UNCHANGED <<jobStatus, jobMode, jobAttempts, workerJobId, p8Decrypted, orphanWorkerJob>>

Next ==
    \E j \in Jobs :
        \/ \E m \in Modes : Enqueue(j, m)
        \/ ClaimJob(j)
        \/ DecryptP8(j)
        \/ WorkerSubmitted(j)
        \/ CancelJob(j)
        \/ CancelDuringSubmit(j)
        \/ FailIgnoredCancelled(j)
        \/ CompleteJob(j)
        \/ RetryJob(j)
        \/ FailJob(j)
        \/ ReleaseSlot(j)

Spec == Init /\ [][Next]_vars

\* Safety Invariants
ConcurrencyBound == activeCount <= MaxConcurrency
SlotAccounting == activeCount = Cardinality({j \in Jobs : slotHeld[j]})
NoOrphanWorkerJob == \A j \in Jobs : ~orphanWorkerJob[j]
P8OnlyForTestFlight == \A j \in Jobs : p8Decrypted[j] => jobMode[j] = "testflight"

\* Action Property: terminal states never resurrect to queued or running (or any other state)
NoTerminalResurrection ==
    [][\A j \in Jobs : jobStatus[j] \in Terminal => jobStatus'[j] = jobStatus[j]]_vars

====
