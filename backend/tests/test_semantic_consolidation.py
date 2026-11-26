from app.schemas import AssistantCaseIssue, AssistantEvidenceStatement
from app.services.semantic_consolidation import semantic_group, TopicPlan, TopicGroup


def sample():
    return [AssistantCaseIssue(title="Zugang", facts=[AssistantEvidenceStatement(text="Versand belegt", source_ids=["S1"])], gaps=["Zustellung offen"]), AssistantCaseIssue(title="Erhalt des Schreibens", party_claims=[AssistantEvidenceStatement(text="Erhalt bestritten", source_ids=["S2"])])]


def test_group_preserves_classifications_and_sources():
    issues = sample()
    result, status = semantic_group(issues, {"S1", "S2"}, lambda _: TopicPlan(groups=[TopicGroup(issue_ids=[1, 0])]))
    assert status == "grouped"
    assert len(result) == 1
    assert result[0].facts == issues[0].facts
    assert result[0].party_claims == issues[1].party_claims
    assert result[0].gaps == issues[0].gaps
    assert issues[1].title == "Erhalt des Schreibens"


def test_invalid_plan_preserves_originals():
    issues = sample()
    for groups in ([[0, 9]], [[0, 1], [1]], [[0, 0]]):
        result, status = semantic_group(issues, {"S1", "S2"}, lambda _: TopicPlan(groups=[TopicGroup(issue_ids=g) for g in groups]))
        assert result == issues and status == "fallback"


def test_provider_failure_preserves_originals():
    def fail(_):
        raise RuntimeError("synthetic failure")
    issues = sample()
    assert semantic_group(issues, {"S1", "S2"}, fail) == (issues, "fallback")


def test_limit_does_not_call_provider():
    issues = sample() * 41
    def fail(_):
        raise AssertionError("must not call")
    assert semantic_group(issues, {"S1", "S2"}, fail) == (issues, "limit")


def test_unassigned_issue_retained():
    issues = sample() + [AssistantCaseIssue(title="Frist", gaps=["Datum offen"])]
    result, status = semantic_group(issues, {"S1", "S2"}, lambda _: TopicPlan(groups=[TopicGroup(issue_ids=[0, 1])]))
    assert status == "grouped" and result[1] == issues[2]
