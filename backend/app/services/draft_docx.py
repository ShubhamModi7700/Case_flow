"""DOCX of a generated draft (Entwurf erstellen).

Header and footer carry the label "KI-Entwurf · nicht bestätigt · <Datum>";
``draft_text.build_draft_text`` leaves both out, so the label never becomes a
review passage. Body: the title, then each section heading and one Word
paragraph per paragraph, last "Offene Punkte". Every text is one line, so the
body comes back in Schriftsatz prüfen as one passage ("Abs. n") per Word
paragraph.

Inline [Sn] markers become "(Fundstelle: <Datei>, S. n)" or
"(Fundstelle: <Datei> vom TT.MM.JJJJ)". Sources of a paragraph that are not
cited inline are added at its end. A ``needs_source`` paragraph ends with
"[Fundstelle fehlt – prüfen]".
"""

from __future__ import annotations

import re
from datetime import date, datetime, timezone
from email.utils import parsedate_to_datetime
from io import BytesIO
from typing import Any, Iterable

from docx import Document as WordDocument

from app import schemas
from app.clock import BERLIN

DRAFT_LABEL = "KI-Entwurf · nicht bestätigt"
MISSING_SOURCE_MARK = "[Fundstelle fehlt – prüfen]"
OPEN_ISSUES_HEADING = "Offene Punkte"
DOCX_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
MAX_FILE_TYPE_CHARS = 60

_MARKER_GROUP = re.compile(r"\[S\d+\](?:\s*\[S\d+\])*")
_MARKER_ID = re.compile(r"\[(S\d+)\]")
_FILE_NAME_FORBIDDEN = re.compile(r'[\\/:*?"<>|\x00-\x1f\x7f]')


def _berlin(value: datetime) -> datetime:
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(BERLIN)


def _one_line(text: str) -> str:
    return " ".join((text or "").split())


def draft_label(created_at: datetime) -> str:
    return f"{DRAFT_LABEL} · {_berlin(created_at):%d.%m.%Y}"


def draft_file_name(document_type: str, created_at: datetime) -> str:
    """Display name: ``KI-Entwurf_<Dokumenttyp>_<YYYY-MM-DD_HHMM>.docx`` (Berlin time)."""
    kind = "_".join(_FILE_NAME_FORBIDDEN.sub("", document_type or "").split())
    kind = kind[:MAX_FILE_TYPE_CHARS].strip("._") or "Entwurf"
    return f"KI-Entwurf_{kind}_{_berlin(created_at):%Y-%m-%d_%H%M}.docx"


def _source_date(value: Any) -> date | None:
    """A date from an email Date header or an ISO date; None otherwise."""
    if not value:
        return None
    text = str(value).strip()
    try:
        return parsedate_to_datetime(text).date()
    except (TypeError, ValueError, IndexError):
        pass
    try:
        return date.fromisoformat(text[:10])
    except ValueError:
        return None


def citation(source: dict[str, Any]) -> str:
    """"<Datei>, S. n", "<Datei> vom TT.MM.JJJJ" or "<Datei>"."""
    filename = source.get("filename") or f"Dokument {source.get('document_id')}"
    if source.get("page_number") is not None:
        return f"{filename}, S. {source['page_number']}"
    found = _source_date(source.get("document_date"))
    if found is not None:
        return f"{filename} vom {found:%d.%m.%Y}"
    return filename


def _citations(source_ids: Iterable[str], by_id: dict[str, dict[str, Any]]) -> str:
    labels = list(dict.fromkeys(citation(by_id[i]) for i in source_ids if i in by_id))
    return f"(Fundstelle: {'; '.join(labels)})" if labels else ""


def render_text(text: str, by_id: dict[str, dict[str, Any]], source_ids: Iterable[str] = (),
                needs_source: bool = False) -> str:
    """One line with readable citations, appended sources and the missing-source mark."""
    inline = set(_MARKER_ID.findall(text or ""))
    rendered = _MARKER_GROUP.sub(lambda m: _citations(_MARKER_ID.findall(m.group(0)), by_id), text or "")
    rendered = re.sub(r"\s+([.,;:])", r"\1", _one_line(rendered))
    appended = _citations([i for i in source_ids if i not in inline], by_id)
    if appended:
        rendered = f"{rendered} {appended}"
    if needs_source:
        rendered = f"{rendered} {MISSING_SOURCE_MARK}"
    return rendered


def build_draft_docx(
    *,
    title: str,
    sections: list[schemas.DraftGenerationSection],
    open_issues: list[str],
    sources: list[dict[str, Any]],
    created_at: datetime,
) -> bytes:
    by_id = {source["source_id"]: source for source in sources}
    document = WordDocument()
    document.core_properties.title = _one_line(title)
    document.core_properties.author = "Case Flow"

    label = draft_label(created_at)
    word_section = document.sections[0]
    word_section.header.paragraphs[0].text = label
    word_section.footer.paragraphs[0].text = label

    document.add_heading(_one_line(title), level=0)
    for section in sections:
        heading = _one_line(section.heading)
        if heading:
            document.add_heading(heading, level=1)
        for paragraph in section.paragraphs:
            text = render_text(paragraph.text, by_id, paragraph.source_ids, paragraph.needs_source)
            if text:
                document.add_paragraph(text)
    issues = [text for text in (render_text(issue, by_id) for issue in open_issues) if text]
    if issues:
        document.add_heading(OPEN_ISSUES_HEADING, level=1)
        for issue in issues:
            document.add_paragraph(issue, style="List Bullet")

    buffer = BytesIO()
    document.save(buffer)
    return buffer.getvalue()
