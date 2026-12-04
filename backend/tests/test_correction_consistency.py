"""Static regression checks for the Phase 2 audit/assignment contract."""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

# SQL files that (re-)define the check on document_case_routing_events.event_type,
# in the order they are applied; the last existing one is in force.
EVENT_TYPE_CHECK_FILES = (
    "case_routing_events.sql",
    "routing_correction_fix.sql",
    "routing_auto_assignment.sql",
)
CHECK_PATTERN = re.compile(r"CHECK\s*\(\s*event_type\s+IN\s*\(([^)]*)\)\s*\)", re.IGNORECASE)
WRITTEN_PATTERN = re.compile(r"""event_type\s*==?\s*["']([^"']+)["']""")

def test_manual_correction_updates_indexed_chunk_case_ids():
    source = (ROOT / "app/routes/documents.py").read_text()
    section = source.split("def assign_document_to_case(", 1)[1].split("@router.post", 1)[0]
    assert 'DocumentChunk' in section
    assert '.update({"case_id": document.case_id}' in section
    assert 'event_type="correction"' in section

def test_sql_accepts_manual_correction_event():
    for filename in ("case_routing_events.sql", "routing_correction_fix.sql"):
        source = (ROOT / "sql" / filename).read_text()
        assert "'correction'" in source


def _routing_event_types_in_code() -> dict[str, set[str]]:
    """Every event_type literal of a routing event in app/ and scripts/, by file.

    Only files that write routing events count; other tables have their own
    event_type values (for example the timeline in routes/timeline.py).
    """
    found: dict[str, set[str]] = {}
    for folder in ("app", "scripts"):
        for path in sorted((ROOT / folder).rglob("*.py")):
            source = path.read_text(encoding="utf-8")
            if "DocumentCaseRoutingEvent" not in source and "_record_case_route_event" not in source:
                continue
            for value in WRITTEN_PATTERN.findall(source):
                found.setdefault(value, set()).add(str(path.relative_to(ROOT)))
    return found


def _allowed_event_types() -> tuple[str, set[str]]:
    """The values of the event_type check in the newest SQL file that defines it."""
    defining = sorted(
        path.name for path in (ROOT / "sql").glob("*.sql")
        if "event_type" in path.read_text(encoding="utf-8")
        and CHECK_PATTERN.search(path.read_text(encoding="utf-8"))
    )
    # A new file that changes the check must be added to EVENT_TYPE_CHECK_FILES.
    assert set(defining) <= set(EVENT_TYPE_CHECK_FILES), defining
    newest = [name for name in EVENT_TYPE_CHECK_FILES if (ROOT / "sql" / name).exists()][-1]
    checks = CHECK_PATTERN.findall((ROOT / "sql" / newest).read_text(encoding="utf-8"))
    assert checks, newest
    return newest, set(re.findall(r"'([^']+)'", checks[-1]))


def test_every_routing_event_type_written_by_the_code_is_allowed_by_the_sql_check():
    written = _routing_event_types_in_code()
    # The scan must find the known writers, or it proves nothing.
    assert {"suggestion", "confirmation", "correction", "auto_assignment"} <= set(written), written
    newest, allowed = _allowed_event_types()
    missing = {value: sorted(files) for value, files in written.items() if value not in allowed}
    assert not missing, f"not allowed by {newest}: {missing}"
