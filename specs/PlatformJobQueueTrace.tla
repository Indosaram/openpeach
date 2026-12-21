---- MODULE PlatformJobQueueTrace ----
EXTENDS Naturals, Sequences, FiniteSets, TLC, Json, IOUtils

JsonFile ==
    IF "TLA_TRACE_FILE" \in DOMAIN IOEnv THEN IOEnv.TLA_TRACE_FILE
    ELSE IF "JSON" \in DOMAIN IOEnv THEN IOEnv.JSON
    ELSE "PlatformJobQueueTrace.ndjson"

TraceLog == ndJsonDeserialize(JsonFile)

Terminal == {"completed", "failed", "cancelled"}
JobIds == {TraceLog[i].jobId : i \in 1..Len(TraceLog)}

VARIABLES
    l,
    jobStatus,
    jobMode,
    p8Decrypted,
    orphanWorkerJob,
    activeCount,
    maxConcurrency

vars == <<l, jobStatus, jobMode, p8Decrypted, orphanWorkerJob, activeCount, maxConcurrency>>

Init ==
    /\ l = 1
    /\ jobStatus = [j \in JobIds |-> "idle"]
    /\ jobMode = [j \in JobIds |-> "simulator"]
    /\ p8Decrypted = [j \in JobIds |-> FALSE]
    /\ orphanWorkerJob = [j \in JobIds |-> FALSE]
    /\ activeCount = 0
    /\ maxConcurrency = IF Len(TraceLog) > 0 THEN TraceLog[1].maxConcurrency ELSE 1

Advance(e) ==
    /\ l' = l + 1
    /\ activeCount' = e.activeCount
    /\ maxConcurrency' = e.maxConcurrency

StepEnqueue(e) ==
    /\ e.action = "Enqueue"
    /\ jobStatus[e.jobId] = "idle"
    /\ e.status = "queued"
    /\ jobStatus' = [jobStatus EXCEPT ![e.jobId] = "queued"]
    /\ jobMode' = [jobMode EXCEPT ![e.jobId] = e.mode]
    /\ UNCHANGED <<p8Decrypted, orphanWorkerJob>>
    /\ Advance(e)

StepClaimJob(e) ==
    /\ e.action = "ClaimJob"
    /\ jobStatus[e.jobId] = "queued"
    /\ e.status = "running"
    /\ jobStatus' = [jobStatus EXCEPT ![e.jobId] = "running"]
    /\ UNCHANGED <<jobMode, p8Decrypted, orphanWorkerJob>>
    /\ Advance(e)

StepDecryptP8(e) ==
    /\ e.action = "DecryptP8"
    /\ jobStatus[e.jobId] = "running"
    /\ jobMode[e.jobId] = "testflight"
    /\ e.mode = "testflight"
    /\ p8Decrypted' = [p8Decrypted EXCEPT ![e.jobId] = TRUE]
    /\ UNCHANGED <<jobStatus, jobMode, orphanWorkerJob>>
    /\ Advance(e)

StepWorkerSubmitted(e) ==
    /\ e.action = "WorkerSubmitted"
    /\ jobStatus[e.jobId] = "running"
    /\ e.status = "running"
    /\ UNCHANGED <<jobStatus, jobMode, p8Decrypted, orphanWorkerJob>>
    /\ Advance(e)

StepCancelJob(e) ==
    /\ e.action = "CancelJob"
    /\ jobStatus[e.jobId] \in {"queued", "running"}
    /\ e.status = "cancelled"
    /\ jobStatus' = [jobStatus EXCEPT ![e.jobId] = "cancelled"]
    /\ UNCHANGED <<jobMode, p8Decrypted, orphanWorkerJob>>
    /\ Advance(e)

StepCancelDuringSubmit(e) ==
    /\ e.action = "CancelDuringSubmit"
    /\ jobStatus[e.jobId] = "cancelled"
    /\ e.status = "cancelled"
    /\ orphanWorkerJob' = [orphanWorkerJob EXCEPT ![e.jobId] = ~e.orphanDeleted]
    /\ UNCHANGED <<jobStatus, jobMode, p8Decrypted>>
    /\ Advance(e)

StepCancelMidFlightIgnored(e) ==
    /\ e.action = "CancelMidFlightIgnored"
    /\ jobStatus[e.jobId] = "cancelled"
    /\ e.status = "cancelled"
    /\ UNCHANGED <<jobStatus, jobMode, p8Decrypted, orphanWorkerJob>>
    /\ Advance(e)

StepFailIgnoredCancelled(e) ==
    /\ e.action = "FailIgnoredCancelled"
    /\ jobStatus[e.jobId] = "cancelled"
    /\ e.status = "cancelled"
    /\ UNCHANGED <<jobStatus, jobMode, p8Decrypted, orphanWorkerJob>>
    /\ Advance(e)

StepRetryJob(e) ==
    /\ e.action = "RetryJob"
    /\ jobStatus[e.jobId] = "running"
    /\ e.status = "queued"
    /\ jobStatus' = [jobStatus EXCEPT ![e.jobId] = "queued"]
    /\ UNCHANGED <<jobMode, p8Decrypted, orphanWorkerJob>>
    /\ Advance(e)

StepFailJob(e) ==
    /\ e.action = "FailJob"
    /\ jobStatus[e.jobId] = "running"
    /\ e.status = "failed"
    /\ jobStatus' = [jobStatus EXCEPT ![e.jobId] = "failed"]
    /\ UNCHANGED <<jobMode, p8Decrypted, orphanWorkerJob>>
    /\ Advance(e)

StepCompleteJob(e) ==
    /\ e.action = "CompleteJob"
    /\ jobStatus[e.jobId] = "running"
    /\ e.status = "completed"
    /\ jobStatus' = [jobStatus EXCEPT ![e.jobId] = "completed"]
    /\ UNCHANGED <<jobMode, p8Decrypted, orphanWorkerJob>>
    /\ Advance(e)

StepReleaseSlot(e) ==
    /\ e.action = "ReleaseSlot"
    /\ UNCHANGED <<jobStatus, jobMode, p8Decrypted, orphanWorkerJob>>
    /\ Advance(e)

Next ==
    \/ /\ l <= Len(TraceLog)
       /\ LET e == TraceLog[l] IN
            \/ StepEnqueue(e)
            \/ StepClaimJob(e)
            \/ StepDecryptP8(e)
            \/ StepWorkerSubmitted(e)
            \/ StepCancelJob(e)
            \/ StepCancelDuringSubmit(e)
            \/ StepCancelMidFlightIgnored(e)
            \/ StepFailIgnoredCancelled(e)
            \/ StepRetryJob(e)
            \/ StepFailJob(e)
            \/ StepCompleteJob(e)
            \/ StepReleaseSlot(e)
    \/ /\ l > Len(TraceLog)
       /\ UNCHANGED vars

Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

TraceAccepted == <>(l > Len(TraceLog))
ConcurrencyBound == activeCount <= maxConcurrency
NoOrphanWorkerJob == \A j \in JobIds : ~orphanWorkerJob[j]
P8OnlyForTestFlight == \A j \in JobIds : p8Decrypted[j] => jobMode[j] = "testflight"
NoTerminalResurrection ==
    [][\A j \in JobIds : jobStatus[j] \in Terminal => jobStatus'[j] = jobStatus[j]]_vars

====
