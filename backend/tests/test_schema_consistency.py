"""Static checks that the repo schema matches production (audit 3.5, 3.11).

No database connection: the SQL file and the Python sources are parsed.
"""
import ast
import re
import unittest
from pathlib import Path

from sqlalchemy import UniqueConstraint

from app import models

BACKEND_DIR = Path(__file__).resolve().parents[1]
SQL_FILE = BACKEND_DIR / "sql" / "ai_rag_improvements.sql"
SCANNED_DIRS = (BACKEND_DIR / "app", BACKEND_DIR / "scripts")
FIELD = "processing_status"
RAW_SQL_WRITE = re.compile(r"processing_status\s*=\s*'(\w+)'", re.IGNORECASE)


def _allowed_processing_statuses() -> set[str]:
    sql = SQL_FILE.read_text(encoding="utf-8")
    match = re.search(
        r"add\s+constraint\s+documents_processing_status_check\s+"
        r"check\s*\(\s*processing_status\s+in\s*\((.*?)\)",
        sql,
        re.IGNORECASE | re.DOTALL,
    )
    if not match:
        raise AssertionError(
            f"documents_processing_status_check not found in {SQL_FILE}"
        )
    return set(re.findall(r"'([^']*)'", match.group(1)))


def _string_constants(node: ast.AST) -> list[str]:
    return [
        child.value
        for child in ast.walk(node)
        if isinstance(child, ast.Constant) and isinstance(child.value, str)
    ]


def _is_field_target(target: ast.AST) -> bool:
    return (isinstance(target, ast.Attribute) and target.attr == FIELD) or (
        isinstance(target, ast.Name) and target.id == FIELD
    )


def _written_values(tree: ast.AST) -> list[tuple[str, int]]:
    """Return (value, line) for every string written to processing_status."""
    found: list[tuple[str, int]] = []
    for node in ast.walk(tree):
        value = None
        if isinstance(node, ast.Assign) and any(
            _is_field_target(t) for t in node.targets
        ):
            value = node.value
        elif isinstance(node, (ast.AnnAssign, ast.AugAssign)) and _is_field_target(
            node.target
        ):
            value = node.value
        elif isinstance(node, ast.keyword) and node.arg == FIELD:
            value = node.value
        elif isinstance(node, ast.Dict):
            for key, item in zip(node.keys, node.values):
                if isinstance(key, ast.Constant) and key.value == FIELD:
                    found.extend((s, item.lineno) for s in _string_constants(item))
        elif isinstance(node, ast.Constant) and isinstance(node.value, str):
            found.extend(
                (m, node.lineno) for m in RAW_SQL_WRITE.findall(node.value)
            )

        if value is not None:
            found.extend((s, value.lineno) for s in _string_constants(value))
    return found


class ProcessingStatusConstraintTests(unittest.TestCase):
    def test_written_processing_status_values_are_allowed_by_sql_check(self):
        allowed = _allowed_processing_statuses()

        written: dict[str, list[str]] = {}
        for directory in SCANNED_DIRS:
            for path in sorted(directory.rglob("*.py")):
                tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
                for value, line in _written_values(tree):
                    location = f"{path.relative_to(BACKEND_DIR)}:{line}"
                    written.setdefault(value, []).append(location)

        # Guard against a broken scanner passing silently.
        self.assertIn("Partial", written)
        self.assertIn("Failed", written)

        missing = {
            value: locations
            for value, locations in written.items()
            if value not in allowed
        }
        self.assertEqual(
            missing,
            {},
            f"processing_status values written in code but not allowed by "
            f"documents_processing_status_check in {SQL_FILE.name} "
            f"(allowed: {sorted(allowed)})",
        )


class DocumentChunkConstraintTests(unittest.TestCase):
    def test_document_chunk_has_production_unique_constraint(self):
        constraints = {
            constraint.name: tuple(column.name for column in constraint.columns)
            for constraint in models.DocumentChunk.__table__.constraints
            if isinstance(constraint, UniqueConstraint)
        }
        self.assertEqual(
            constraints.get("document_chunks_document_id_chunk_index_key"),
            ("document_id", "chunk_index"),
        )


if __name__ == "__main__":
    unittest.main()
