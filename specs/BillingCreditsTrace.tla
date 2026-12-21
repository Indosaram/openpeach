---- MODULE BillingCreditsTrace ----
EXTENDS Naturals, Sequences, FiniteSets, TLC, Json, IOUtils

JsonFile ==
    IF "TLA_TRACE_FILE" \in DOMAIN IOEnv THEN IOEnv.TLA_TRACE_FILE
    ELSE IF "JSON" \in DOMAIN IOEnv THEN IOEnv.JSON
    ELSE "BillingCreditsTrace.ndjson"

TraceLog == ndJsonDeserialize(JsonFile)

Plans == {"free", "pro", "enterprise", "self-hosted"}

PlanRank(p) ==
    CASE p = "free" -> 0
      [] p = "pro" -> 1
      [] p = "enterprise" -> 2
      [] p = "self-hosted" -> 3

EventIds == {TraceLog[i].stripeEventId : i \in {k \in 1..Len(TraceLog) : TraceLog[k].action \in {"ApplyCredit", "DuplicateEventIgnored"}}}

VARIABLES
    l,
    processedEvents,
    creditCount,
    macSecondsBalance,
    plan

vars == <<l, processedEvents, creditCount, macSecondsBalance, plan>>

Init ==
    /\ l = 1
    /\ processedEvents = {}
    /\ creditCount = [e \in EventIds |-> 0]
    /\ macSecondsBalance = IF Len(TraceLog) > 0 /\ TraceLog[1].action = "InitTenant" THEN TraceLog[1].macSecondsBalance ELSE 0
    /\ plan = IF Len(TraceLog) > 0 /\ TraceLog[1].action = "InitTenant" THEN TraceLog[1].plan ELSE "free"

StepInitTenant(e) ==
    /\ e.action = "InitTenant"
    /\ macSecondsBalance' = e.macSecondsBalance
    /\ plan' = e.plan
    /\ UNCHANGED <<processedEvents, creditCount>>
    /\ l' = l + 1

StepApplyCredit(e) ==
    /\ e.action = "ApplyCredit"
    /\ e.applied = TRUE
    /\ e.stripeEventId \notin processedEvents
    /\ processedEvents' = processedEvents \cup {e.stripeEventId}
    /\ creditCount' = [creditCount EXCEPT ![e.stripeEventId] = @ + 1]
    /\ macSecondsBalance' = e.macSecondsBalance
    /\ plan' = e.plan
    /\ l' = l + 1

StepDuplicateEventIgnored(e) ==
    /\ e.action = "DuplicateEventIgnored"
    /\ e.applied = FALSE
    /\ e.stripeEventId \in processedEvents
    /\ macSecondsBalance' = macSecondsBalance
    /\ plan' = plan
    /\ UNCHANGED <<processedEvents, creditCount>>
    /\ l' = l + 1

StepDeductCredits(e) ==
    /\ e.action = "DeductCredits"
    /\ macSecondsBalance' = e.macSecondsBalance
    /\ plan' = e.plan
    /\ UNCHANGED <<processedEvents, creditCount>>
    /\ l' = l + 1

Next ==
    \/ /\ l <= Len(TraceLog)
       /\ LET e == TraceLog[l] IN
            \/ StepInitTenant(e)
            \/ StepApplyCredit(e)
            \/ StepDuplicateEventIgnored(e)
            \/ StepDeductCredits(e)
    \/ /\ l > Len(TraceLog)
       /\ UNCHANGED vars

Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

TraceAccepted == <>(l > Len(TraceLog))
AtMostOnceCredit == \A e \in EventIds : creditCount[e] <= 1
BalanceNonNegative == macSecondsBalance >= 0
MonotonicPlanRank ==
    [][PlanRank(plan') >= PlanRank(plan)]_vars

====
