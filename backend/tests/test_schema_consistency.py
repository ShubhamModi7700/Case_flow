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


ROLE_SQL_FILE = BACKEND_DIR / "sql" / "document_role.sql"
DRAFT_REVIEWS_SQL_FILE = BACKEND_DIR / "sql" / "draft_reviews.sql"


def _role_values_written(tree: ast.AST, names: dict[str, str]) -> list[tuple[str, int]]:
    """(value, line) for every value written to document_role.

    A written name (e.g. DRAFT) is resolved from services/document_roles.py;
    an unknown name is reported as "<unresolved NAME>".
    """
    found: list[tuple[str, int]] = []

    def collect(value: ast.AST) -> None:
        if isinstance(value, ast.Constant) and isinstance(value.value, str):
            found.append((value.value, value.lineno))
        elif isinstance(value, ast.Name):
            found.append((names.get(value.id, f"<unresolved {value.id}>"), value.lineno))
        elif isinstance(value, ast.Attribute):
            found.append((names.get(value.attr, f"<unresolved {value.attr}>"), value.lineno))

    for node in ast.walk(tree):
        if isinstance(node, ast.Assign):
            if any(isinstance(t, ast.Attribute) and t.attr == "document_role" for t in node.targets):
                collect(node.value)
        elif isinstance(node, ast.keyword) and node.arg == "document_role":
            collect(node.value)
    return found


class DocumentRoleConstraintTests(unittest.TestCase):
    """documents.document_role: model, code and sql/document_role.sql agree."""

    def _sql(self) -> str:
        return ROLE_SQL_FILE.read_text(encoding="utf-8")

    def test_check_constraint_values_equal_the_code_roles(self):
        from app.services import document_roles

        match = re.search(
            r"constraint\s+documents_document_role_check\s+check\s*\(\s*document_role\s+in\s*\((.*?)\)",
            self._sql(), re.IGNORECASE | re.DOTALL,
        )
        self.assertIsNotNone(match, f"documents_document_role_check not found in {ROLE_SQL_FILE.name}")
        self.assertEqual(set(re.findall(r"'([^']*)'", match.group(1))), set(document_roles.DOCUMENT_ROLES))

    def test_column_default_matches_the_model(self):
        match = re.search(
            r"add\s+column\s+if\s+not\s+exists\s+document_role\s+varchar\((\d+)\)\s+not\s+null\s+default\s+'(\w+)'",
            self._sql(), re.IGNORECASE,
        )
        self.assertIsNotNone(match)
        column = models.Document.__table__.c.document_role
        self.assertEqual(int(match.group(1)), column.type.length)
        self.assertFalse(column.nullable)
        self.assertEqual(match.group(2), column.default.arg)
        self.assertEqual(match.group(2), column.server_default.arg)

    def test_written_document_roles_are_allowed(self):
        from app.services import document_roles

        names = {"DRAFT": document_roles.DRAFT, "EVIDENCE": document_roles.EVIDENCE}
        written: dict[str, list[str]] = {}
        for directory in SCANNED_DIRS:
            for path in sorted(directory.rglob("*.py")):
                tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
                for value, line in _role_values_written(tree, names):
                    written.setdefault(value, []).append(f"{path.relative_to(BACKEND_DIR)}:{line}")

        self.assertIn("draft", written)  # guard against a broken scanner
        missing = {v: loc for v, loc in written.items() if v not in document_roles.DOCUMENT_ROLES}
        self.assertEqual(missing, {}, "document_role values written in code but not allowed by the SQL check")


def _sql_table_columns(sql: str, table: str) -> dict[str, str]:
    match = re.search(
        rf"create\s+table\s+if\s+not\s+exists\s+public\.{table}\s*\((.*?)\);",
        sql, re.IGNORECASE | re.DOTALL,
    )
    if not match:
        raise AssertionError(f"create table {table} not found")
    columns = {}
    for line in match.group(1).splitlines():
        line = line.strip().rstrip(",")
        if line:
            name, definition = line.split(None, 1)
            columns[name] = definition.upper()
    return columns


def _assert_table_matches_model(case: unittest.TestCase, sql_file: Path, model) -> dict[str, str]:
    """Columns, NOT NULL, FK targets and ON DELETE of the SQL file equal the model."""
    table = model.__table__
    sql_columns = _sql_table_columns(sql_file.read_text(encoding="utf-8"), table.name)
    case.assertEqual(set(sql_columns), {column.name for column in table.columns})

    for column in table.columns:
        definition = sql_columns[column.name]
        with case.subTest(column=column.name):
            required = "NOT NULL" in definition or "PRIMARY KEY" in definition
            case.assertEqual(required, not column.nullable)
            [fk] = list(column.foreign_keys) or [None]
            reference = re.search(r"REFERENCES\s+PUBLIC\.(\w+)\((\w+)\)(?:\s+ON\s+DELETE\s+(SET NULL|CASCADE))?", definition)
            if fk is None:
                case.assertIsNone(reference)
            else:
                case.assertIsNotNone(reference)
                case.assertEqual(reference.group(1).lower(), fk.column.table.name)
                case.assertEqual(reference.group(2).lower(), fk.column.name)
                case.assertEqual(reference.group(3), (fk.ondelete or "").upper() or None)
    return sql_columns


class DraftReviewsTableTests(unittest.TestCase):
    """sql/draft_reviews.sql matches models.DraftReview."""

    def test_columns_nullability_and_foreign_keys_match(self):
        _assert_table_matches_model(self, DRAFT_REVIEWS_SQL_FILE, models.DraftReview)


DRAFT_GENERATIONS_SQL_FILE = BACKEND_DIR / "sql" / "draft_generations.sql"


class DraftGenerationsTableTests(unittest.TestCase):
    """sql/draft_generations.sql matches models.DraftGeneration."""

    def test_columns_nullability_and_foreign_keys_match(self):
        _assert_table_matches_model(self, DRAFT_GENERATIONS_SQL_FILE, models.DraftGeneration)

    def test_on_delete_rules(self):
        # The case owns its generations; a deleted document or user only unlinks them.
        rules = {
            column.name: next(iter(column.foreign_keys)).ondelete
            for column in models.DraftGeneration.__table__.columns
            if column.foreign_keys
        }
        self.assertEqual(rules, {"case_id": "CASCADE", "document_id": "SET NULL",
                                 "ai_query_id": "SET NULL", "created_by": "SET NULL"})

    def test_sources_default_to_an_empty_list(self):
        columns = _assert_table_matches_model(self, DRAFT_GENERATIONS_SQL_FILE, models.DraftGeneration)
        self.assertIn("DEFAULT '[]'::JSONB", columns["sources_json"])
        default = models.DraftGeneration.__table__.c.sources_json.default
        self.assertTrue(default.is_callable)
        self.assertEqual(default.arg(None), [])


CHAT_CONVERSATIONS_SQL_FILE = BACKEND_DIR / "sql" / "chat_conversations.sql"


class ChatConversationsTableTests(unittest.TestCase):
    """sql/chat_conversations.sql matches models.AssistantChatConversation and
    keeps every existing chat message (backfill "Bisheriger Verlauf")."""

    def _sql(self) -> str:
        return CHAT_CONVERSATIONS_SQL_FILE.read_text(encoding="utf-8")

    def test_columns_nullability_and_foreign_keys_match(self):
        _assert_table_matches_model(self, CHAT_CONVERSATIONS_SQL_FILE, models.AssistantChatConversation)

    def test_message_column_conversation_id_matches_the_model(self):
        match = re.search(
            r"alter\s+table\s+public\.assistant_chat_messages\s+add\s+column\s+if\s+not\s+exists\s+"
            r"conversation_id\s+integer\s+references\s+public\.(\w+)\((\w+)\)\s+on\s+delete\s+(cascade|set null)",
            self._sql(), re.IGNORECASE,
        )
        self.assertIsNotNone(match)
        column = models.AssistantChatMessage.__table__.c.conversation_id
        [fk] = list(column.foreign_keys)
        self.assertTrue(column.nullable)
        self.assertEqual(match.group(1).lower(), fk.column.table.name)
        self.assertEqual(match.group(2).lower(), fk.column.name)
        self.assertEqual(match.group(3).upper(), fk.ondelete)
        self.assertEqual(fk.ondelete, "CASCADE")

    def test_backfill_puts_existing_messages_into_bisheriger_verlauf(self):
        sql = " ".join(self._sql().split())
        backfill = sql[sql.lower().index("with orphan as"):]
        # One conversation per (case, user), only for messages without one,
        # so a second run changes nothing.
        self.assertRegex(backfill, r"(?i)where conversation_id is null group by case_id, user_id")
        self.assertIn("'Bisheriger Verlauf'", backfill)
        self.assertRegex(backfill, r"(?i)min\(created_at\).*max\(created_at\)")
        self.assertRegex(
            backfill,
            r"(?i)update public\.assistant_chat_messages m set conversation_id = c\.id from created c "
            r"where m\.case_id = c\.case_id and m\.user_id = c\.user_id and m\.conversation_id is null;",
        )


CASE_DEADLINES_SQL_FILE = BACKEND_DIR / "sql" / "case_deadlines.sql"
SECURITY_ALL_TABLES_SQL_FILE = BACKEND_DIR / "sql" / "security_all_tables.sql"


def _check_values(sql: str, constraint: str, column: str) -> set[str]:
    match = re.search(
        rf"add\s+constraint\s+{constraint}\s+check\s*\(\s*{column}\s+in\s*\((.*?)\)\s*\)",
        sql, re.IGNORECASE | re.DOTALL,
    )
    if not match:
        raise AssertionError(f"{constraint} not found")
    return set(re.findall(r"'([^']*)'", match.group(1)))


class CaseDeadlinesTableTests(unittest.TestCase):
    """sql/case_deadlines.sql matches models.CaseDeadline and the code (step 25)."""

    def _sql(self) -> str:
        return CASE_DEADLINES_SQL_FILE.read_text(encoding="utf-8")

    def test_columns_nullability_and_foreign_keys_match(self):
        columns = _assert_table_matches_model(self, CASE_DEADLINES_SQL_FILE, models.CaseDeadline)
        self.assertIn("DEFAULT 'SONSTIGE'", columns["deadline_type"])
        self.assertIn("DEFAULT 'SUGGESTED'", columns["status"])
        table = models.CaseDeadline.__table__
        self.assertEqual(table.c.deadline_type.server_default.arg, "Sonstige")
        self.assertEqual(table.c.status.server_default.arg, "suggested")

    def test_on_delete_rules(self):
        # The case owns its deadlines; a deleted document, suggestion or user only unlinks them.
        rules = {
            column.name: next(iter(column.foreign_keys)).ondelete
            for column in models.CaseDeadline.__table__.columns
            if column.foreign_keys
        }
        self.assertEqual(rules, {
            "case_id": "CASCADE", "source_document_id": "SET NULL", "source_suggestion_id": "SET NULL",
            "created_by": "SET NULL", "confirmed_by": "SET NULL", "closed_by": "SET NULL",
        })

    def test_status_and_type_checks_equal_the_code(self):
        from app.services import case_deadlines

        sql = self._sql()
        self.assertEqual(
            _check_values(sql, "case_deadlines_status_check", "status"),
            set(case_deadlines.DEADLINE_STATUSES),
        )
        self.assertEqual(
            _check_values(sql, "case_deadlines_type_check", "deadline_type"),
            set(case_deadlines.DEADLINE_TYPES),
        )
        match = re.search(r"preparation_lead_days\s+between\s+0\s+and\s+(\d+)", sql, re.IGNORECASE)
        self.assertIsNotNone(match)
        self.assertEqual(int(match.group(1)), case_deadlines.MAX_LEAD_DAYS)

    def test_row_level_security_is_on(self):
        rls = r"(?i)alter\s+table\s+public\.case_deadlines\s+enable\s+row\s+level\s+security"
        self.assertRegex(self._sql(), rls)
        self.assertRegex(SECURITY_ALL_TABLES_SQL_FILE.read_text(encoding="utf-8"), rls)

    def test_backfill_turns_each_hauptfrist_into_a_confirmed_deadline_once(self):
        from app.services import case_deadlines

        sql = " ".join(self._sql().split())
        backfill = sql[sql.lower().index("insert into public.case_deadlines"):]
        self.assertRegex(
            backfill,
            rf"(?i)select c\.id, c\.primary_deadline, 'Sonstige', '{case_deadlines.LEGACY_DESCRIPTION}', "
            rf"{case_deadlines.DEFAULT_LEAD_DAYS['Sonstige']}, 'confirmed'",
        )
        self.assertRegex(backfill, r"(?i)where c\.primary_deadline is not null and not exists")
        self.assertRegex(backfill, r"(?i)d\.case_id = c\.id and d\.due_date = c\.primary_deadline")


LOGIN_THROTTLES_SQL_FILE = BACKEND_DIR / "sql" / "login_throttles.sql"


class LoginThrottlesTableTests(unittest.TestCase):
    """sql/login_throttles.sql matches models.LoginThrottle and the code (step 31)."""

    def _sql(self) -> str:
        return LOGIN_THROTTLES_SQL_FILE.read_text(encoding="utf-8")

    def _model(self):
        model = getattr(models, "LoginThrottle", None)
        self.assertIsNotNone(model, "models.LoginThrottle is missing")
        return model

    def test_columns_nullability_and_keys_match(self):
        model = self._model()
        columns = _assert_table_matches_model(self, LOGIN_THROTTLES_SQL_FILE, model)
        self.assertIn("PRIMARY KEY", columns["key_hash"])
        self.assertIn("VARCHAR(64)", columns["key_hash"])
        self.assertEqual([c.name for c in model.__table__.primary_key.columns], ["key_hash"])
        self.assertIn("DEFAULT 0", columns["failures"])
        self.assertEqual(model.__table__.c.failures.server_default.arg, "0")

    def test_scope_check_equals_the_code(self):
        from app.services import login_throttle

        self.assertEqual(
            _check_values(self._sql(), "login_throttles_scope_check", "scope"),
            set(login_throttle.SCOPES),
        )

    def test_row_level_security_is_on(self):
        rls = r"(?i)alter\s+table\s+public\.login_throttles\s+enable\s+row\s+level\s+security"
        self.assertRegex(self._sql(), rls)
        self.assertRegex(SECURITY_ALL_TABLES_SQL_FILE.read_text(encoding="utf-8"), rls)

    def test_cleanup_index_on_updated_at(self):
        self.assertRegex(
            " ".join(self._sql().split()),
            r"(?i)create index if not exists ix_login_throttles_updated_at on public\.login_throttles\(updated_at\)",
        )


if __name__ == "__main__":
    unittest.main()
