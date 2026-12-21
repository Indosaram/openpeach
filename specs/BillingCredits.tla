---- MODULE BillingCredits ----
EXTENDS Naturals, FiniteSets

CONSTANTS Events, CreditDeltas, DeductDeltas, MaxBalance

Plans == {"free", "pro", "enterprise", "self-hosted"}

PlanRank(p) ==
    CASE p = "free" -> 0
      [] p = "pro" -> 1
      [] p = "enterprise" -> 2
      [] p = "self-hosted" -> 3

VARIABLES
    processedEvents,
    creditCount,
    macSecondsBalance,
    plan

vars == <<processedEvents, creditCount, macSecondsBalance, plan>>

TypeOK ==
    /\ processedEvents \subseteq Events
    /\ creditCount \in [Events -> Nat]
    /\ macSecondsBalance \in Nat
    /\ plan \in Plans

Init ==
    /\ processedEvents = {}
    /\ creditCount = [e \in Events |-> 0]
    /\ macSecondsBalance = 300
    /\ plan = "free"

\* Defect #3 fix: atomic INSERT OR IGNORE idempotency + monotonic plan rank (no downgrade).
ApplyCredit(e, delta, reqPlan) ==
    /\ e \notin processedEvents
    /\ macSecondsBalance + delta <= MaxBalance
    /\ processedEvents' = processedEvents \cup {e}
    /\ creditCount' = [creditCount EXCEPT ![e] = @ + 1]
    /\ macSecondsBalance' = macSecondsBalance + delta
    /\ plan' = IF PlanRank(reqPlan) > PlanRank(plan) THEN reqPlan ELSE plan

ApplyCreditNoPlan(e, delta) ==
    /\ e \notin processedEvents
    /\ macSecondsBalance + delta <= MaxBalance
    /\ processedEvents' = processedEvents \cup {e}
    /\ creditCount' = [creditCount EXCEPT ![e] = @ + 1]
    /\ macSecondsBalance' = macSecondsBalance + delta
    /\ UNCHANGED plan

DuplicateEventIgnored(e) ==
    /\ e \in processedEvents
    /\ UNCHANGED vars

DeductCredits(delta) ==
    /\ IF plan = "self-hosted"
       THEN macSecondsBalance' = macSecondsBalance
       ELSE macSecondsBalance' = IF macSecondsBalance >= delta THEN macSecondsBalance - delta ELSE 0
    /\ UNCHANGED <<processedEvents, creditCount, plan>>

Next ==
    \/ \E e \in Events, d \in CreditDeltas, p \in Plans : ApplyCredit(e, d, p)
    \/ \E e \in Events, d \in CreditDeltas : ApplyCreditNoPlan(e, d)
    \/ \E e \in Events : DuplicateEventIgnored(e)
    \/ \E d \in DeductDeltas : DeductCredits(d)

Spec == Init /\ [][Next]_vars

\* Safety Invariants
AtMostOnceCredit == \A e \in Events : creditCount[e] <= 1
BalanceNonNegative == macSecondsBalance >= 0
ProcessedConsistency == \A e \in Events : (creditCount[e] > 0) <=> (e \in processedEvents)

\* Action Property: plan rank is monotonically non-decreasing (never downgrades)
MonotonicPlanRank ==
    [][PlanRank(plan') >= PlanRank(plan)]_vars

====
