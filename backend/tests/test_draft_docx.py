"""DOCX of a generated draft (Entwurf erstellen) and its upload.

The round trip runs the DOCX through the real extraction and chunking
(``prepare_document_chunks``, ``split_text``) and the real
``build_draft_text`` of Schriftsatz prüfen: every Word paragraph comes back
1:1 as "Abs. n", and the label in header and footer is left out.
No real Supabase call: storage uses a fake ``httpx.Client``.
"""

from datetime import datetime, timezone
from io import BytesIO
from types import SimpleNamespace

import pytest
from docx import Document as WordDocument

from app import schemas, storage
from app.errors import ConfigurationError
from app.services import chunking
from app.services.document_indexing import prepare_document_chunks
from app.services.draft_docx import (
    DRAFT_LABEL,
    MISSING_SOURCE_MARK,
    build_draft_docx,
    citation,
    draft_file_name,
    render_text,
)
from app.services.draft_text import build_draft_text

CREATED = datetime(2026, 12, 2, 9, 5, tzinfo=timezone.utc)  # 10:05 in Berlin

SOURCES = [
    {"source_id": "S1", "document_id": 11, "filename": "Kaufvertrag.pdf", "page_number": 3, "document_date": None},
    {"source_id": "S2", "document_id": 12, "filename": "Schreiben_Gegenseite.eml", "page_number": None,
     "document_date": "Mon, 16 Nov 2026 10:30:00 +0100"},
    {"source_id": "S3", "document_id": 13, "filename": "Rechnung.docx", "page_number": None,
     "document_date": "2026-10-01"},
    {"source_id": "S4", "document_id": 14, "filename": "Notiz.txt", "page_number": None, "document_date": None},
]
BY_ID = {source["source_id"]: source for source in SOURCES}


def _paragraph(text, kind="fact", source_ids=(), needs_source=False):
    return schemas.DraftGenerationParagraph(
        kind=kind, text=text, source_ids=list(source_ids), needs_source=needs_source)


def _section(heading, paragraphs):
    return schemas.DraftGenerationSection(heading=heading, paragraphs=paragraphs)


def _docx(*, title="Stellungnahme", sections=None, open_issues=(), created_at=CREATED):
    sections = sections if sections is not None else [_section("Sachverhalt", [_paragraph("Text.", kind="formal")])]
    return WordDocument(BytesIO(build_draft_docx(
        title=title, sections=sections, open_issues=list(open_issues), sources=SOURCES, created_at=created_at,
    )))


def _body(document):
    return [paragraph.text for paragraph in document.paragraphs]


# --- Round trip through the real chunking and build_draft_text ------------


@pytest.fixture(params=["tiktoken", "fallback"])
def split_mode(request, monkeypatch):
    if request.param == "fallback":
        monkeypatch.setattr(chunking, "_encoding", lambda: None)
    return request.param


def _long_fact(n):
    return (
        f"Am {n}. Oktober 2026 hat die Gegenseite eine weitere Zahlungsaufforderung über {n * 150} Euro "
        f"übersandt, die nach dem Kaufvertrag nicht fällig war, weil die Abnahme der Ware ausstand [S1]."
    )


def test_round_trip_gives_every_paragraph_back_as_abs_n(split_mode):
    sections = [
        _section("Sachverhalt", [_paragraph(_long_fact(n), source_ids=["S1"]) for n in range(1, 13)]
                 + [_paragraph("Die Gegenseite behauptet eine Teilzahlung vom 3. November.", needs_source=True)]),
        _section("Rechtliche Würdigung", [
            _paragraph(f"Argument {n}: Eine Fälligkeit setzt die Abnahme voraus, die bis heute nicht "
                       f"erfolgt ist; die Forderung ist daher derzeit nicht begründet.", kind="argument")
            for n in range(1, 11)
        ] + [_paragraph("Die Rechnung nennt einen anderen Betrag [S3].", source_ids=["S3", "S2"])]),
        _section("Antrag", [_paragraph("Wir fordern Sie auf, die Forderung zurückzunehmen.", kind="request")]),
    ]
    issues = ["Zahlungseingang vom 3. November klären [S2].", "Abnahmeprotokoll anfordern."]
    data = build_draft_docx(title="Stellungnahme zur Forderung", sections=sections,
                            open_issues=issues, sources=SOURCES, created_at=CREATED)

    prepared, warnings = prepare_document_chunks(file_name="KI-Entwurf_Stellungnahme.docx", content=data)
    assert warnings == []
    parts = [item["metadata"].get("docx_part") for item in prepared]
    assert parts.count("body") > 1  # the body really is cut into overlapping chunks
    label = f"{DRAFT_LABEL} · 02.12.2026"
    assert [item["content"] for item in prepared if item["metadata"].get("docx_part") == "header"] == [f"[Kopfzeile] {label}"]
    assert [item["content"] for item in prepared if item["metadata"].get("docx_part") == "footer"] == [f"[Fußzeile] {label}"]

    chunks = [
        SimpleNamespace(id=index + 1, chunk_index=index, content=item["content"], page_number=item["page_number"],
                        sheet_name=item["sheet_name"], email_section=item["email_section"],
                        metadata_json=item["metadata"])
        for index, item in enumerate(prepared)
    ]
    draft = build_draft_text(chunks, is_pdf=False)

    expected = ["Stellungnahme zur Forderung", "Sachverhalt"]
    expected += [_long_fact(n).replace("[S1]", "(Fundstelle: Kaufvertrag.pdf, S. 3)") for n in range(1, 13)]
    expected += [f"Die Gegenseite behauptet eine Teilzahlung vom 3. November. {MISSING_SOURCE_MARK}",
                 "Rechtliche Würdigung"]
    expected += [p.text for p in sections[1].paragraphs[:10]]
    expected += [
        "Die Rechnung nennt einen anderen Betrag (Fundstelle: Rechnung.docx vom 01.10.2026). "
        "(Fundstelle: Schreiben_Gegenseite.eml vom 16.11.2026)",
        "Antrag", "Wir fordern Sie auf, die Forderung zurückzunehmen.",
        "Offene Punkte", "Zahlungseingang vom 3. November klären (Fundstelle: Schreiben_Gegenseite.eml vom 16.11.2026).",
        "Abnahmeprotokoll anfordern.",
    ]
    assert [p.text for p in draft.passages] == expected
    assert _body(WordDocument(BytesIO(data))) == expected
    assert [p.label for p in draft.passages] == [f"Abs. {n}" for n in range(1, len(expected) + 1)]
    assert draft.overlap_uncertain is False
    assert not any(DRAFT_LABEL in p.text or "Kopfzeile" in p.text for p in draft.passages)


# --- Header, footer, body --------------------------------------------------


def test_header_and_footer_carry_the_label_with_the_berlin_date():
    document = _docx()
    assert document.sections[0].header.paragraphs[0].text == "KI-Entwurf · nicht bestätigt · 02.12.2026"
    assert document.sections[0].footer.paragraphs[0].text == "KI-Entwurf · nicht bestätigt · 02.12.2026"
    assert all(DRAFT_LABEL not in text for text in _body(document))


@pytest.mark.parametrize("created_at, expected", [
    (datetime(2026, 12, 1, 23, 30, tzinfo=timezone.utc), "02.12.2026"),  # CET, after Berlin midnight
    (datetime(2026, 7, 1, 22, 15, tzinfo=timezone.utc), "02.07.2026"),   # CEST
    (datetime(2026, 12, 1, 23, 30), "02.12.2026"),                       # naive = UTC
])
def test_label_date_is_the_berlin_day(created_at, expected):
    document = _docx(created_at=created_at)
    assert document.sections[0].header.paragraphs[0].text.endswith(f"· {expected}")


def test_body_order_and_styles():
    document = _docx(
        title="Stellungnahme",
        sections=[_section("Sachverhalt", [_paragraph("Erster Absatz [S1].", source_ids=["S1"])]),
                  _section("Antrag", [_paragraph("Zweiter Absatz.", kind="request")])],
        open_issues=["Frist prüfen."],
    )
    assert [(p.style.name, p.text) for p in document.paragraphs] == [
        ("Title", "Stellungnahme"),
        ("Heading 1", "Sachverhalt"),
        ("Normal", "Erster Absatz (Fundstelle: Kaufvertrag.pdf, S. 3)."),
        ("Heading 1", "Antrag"),
        ("Normal", "Zweiter Absatz."),
        ("Heading 1", "Offene Punkte"),
        ("List Bullet", "Frist prüfen."),
    ]


def test_no_open_points_no_open_points_heading_and_empty_heading_left_out():
    document = _docx(sections=[_section("", [_paragraph("Nur ein Absatz.", kind="formal")])], open_issues=[])
    assert _body(document) == ["Stellungnahme", "Nur ein Absatz."]


def test_line_break_in_a_text_gives_one_paragraph():
    document = _docx(title="Titel\nzweite Zeile",
                     sections=[_section("Kopf\nzeile", [_paragraph("Zeile eins\nZeile zwei\n\n drei", kind="formal")])])
    assert _body(document) == ["Titel zweite Zeile", "Kopf zeile", "Zeile eins Zeile zwei drei"]


def test_core_properties():
    document = _docx(title="Stellungnahme zur Forderung")
    assert document.core_properties.title == "Stellungnahme zur Forderung"
    assert document.core_properties.author == "Case Flow"


# --- Citations -------------------------------------------------------------


@pytest.mark.parametrize("source_id, expected", [
    ("S1", "Kaufvertrag.pdf, S. 3"),
    ("S2", "Schreiben_Gegenseite.eml vom 16.11.2026"),
    ("S3", "Rechnung.docx vom 01.10.2026"),
    ("S4", "Notiz.txt"),
])
def test_citation_forms(source_id, expected):
    assert citation(BY_ID[source_id]) == expected


def test_unreadable_date_gives_the_file_name_only():
    assert citation({"source_id": "S9", "filename": "Akte.txt", "document_date": "irgendwann"}) == "Akte.txt"


def test_adjacent_markers_become_one_citation_without_duplicates():
    assert render_text("Belegt [S1] [S4][S1].", BY_ID) == (
        "Belegt (Fundstelle: Kaufvertrag.pdf, S. 3; Notiz.txt).")


def test_sources_not_cited_inline_are_added_at_the_end():
    assert render_text("Belegt [S1].", BY_ID, ["S1", "S4"]) == (
        "Belegt (Fundstelle: Kaufvertrag.pdf, S. 3). (Fundstelle: Notiz.txt)")
    assert render_text("Ohne Marker.", BY_ID, ["S4"]) == "Ohne Marker. (Fundstelle: Notiz.txt)"


def test_missing_source_mark():
    assert render_text("Behauptet.", BY_ID, [], needs_source=True) == "Behauptet. [Fundstelle fehlt – prüfen]"
    assert MISSING_SOURCE_MARK == "[Fundstelle fehlt – prüfen]"


def test_unknown_marker_is_not_shown():
    assert render_text("Text [S99].", BY_ID) == "Text."


# --- File name -------------------------------------------------------------


def test_file_name_format_in_berlin_time():
    assert draft_file_name("Stellungnahme", CREATED) == "KI-Entwurf_Stellungnahme_2026-12-02_1005.docx"
    assert draft_file_name("Stellungnahme", datetime(2026, 12, 1, 23, 30, tzinfo=timezone.utc)) == (
        "KI-Entwurf_Stellungnahme_2026-12-02_0030.docx")


def test_file_name_sanitizing():
    assert draft_file_name("Schreiben an Gegenseite", CREATED) == "KI-Entwurf_Schreiben_an_Gegenseite_2026-12-02_1005.docx"
    assert draft_file_name('Antrag: Frist/Verlängerung? "eilig" <a|b>\t', CREATED) == (
        "KI-Entwurf_Antrag_FristVerlängerung_eilig_ab_2026-12-02_1005.docx")
    assert draft_file_name("Größe Äußerung", CREATED).startswith("KI-Entwurf_Größe_Äußerung_")


def test_file_name_length_and_empty_type():
    long_name = draft_file_name("x" * 200, CREATED)
    assert long_name == f"KI-Entwurf_{'x' * 60}_2026-12-02_1005.docx"
    assert draft_file_name(' /:*? ', CREATED) == "KI-Entwurf_Entwurf_2026-12-02_1005.docx"
    assert draft_file_name("...", CREATED) == "KI-Entwurf_Entwurf_2026-12-02_1005.docx"


# --- storage.upload_object -------------------------------------------------


class _FakeClient:
    calls: list[dict] = []
    status_code = 200

    def __init__(self, *args, **kwargs):
        self.timeout = kwargs.get("timeout")

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def post(self, url, *, content=None, headers=None, **kwargs):
        _FakeClient.calls.append({"url": url, "content": content, "headers": headers, "timeout": self.timeout})
        return SimpleNamespace(status_code=_FakeClient.status_code, text="Duplicate: The resource already exists")


@pytest.fixture
def fake_storage(monkeypatch):
    _FakeClient.calls = []
    _FakeClient.status_code = 200
    monkeypatch.setattr(storage, "SUPABASE_URL", "https://example.supabase.co")
    monkeypatch.setattr(storage, "SUPABASE_SERVICE_ROLE_KEY", "service-key")
    monkeypatch.setattr(storage, "SUPABASE_STORAGE_BUCKET", "case-documents")
    monkeypatch.setattr(storage.httpx, "Client", _FakeClient)
    return _FakeClient


def test_upload_object_posts_the_bytes_without_upsert(fake_storage):
    storage.upload_object("documents/generated/ab12_KI Entwurf.docx", b"PK\x03\x04", "application/test")

    assert len(fake_storage.calls) == 1
    call = fake_storage.calls[0]
    assert call["url"] == (
        "https://example.supabase.co/storage/v1/object/case-documents/documents/generated/ab12_KI%20Entwurf.docx")
    assert call["content"] == b"PK\x03\x04"
    assert call["headers"] == {
        "Authorization": "Bearer service-key",
        "apikey": "service-key",
        "Content-Type": "application/test",
        "x-upsert": "false",
    }
    assert call["timeout"] == storage.REQUEST_TIMEOUT_SECONDS


def test_upload_object_error_raises_with_the_status(fake_storage):
    fake_storage.status_code = 409
    with pytest.raises(RuntimeError, match=r"Supabase Storage upload failed \(409\)"):
        storage.upload_object("documents/generated/x.docx", b"x", "application/test")


def test_upload_object_without_configuration_sends_nothing(fake_storage, monkeypatch):
    monkeypatch.setattr(storage, "SUPABASE_SERVICE_ROLE_KEY", "")
    with pytest.raises(ConfigurationError):
        storage.upload_object("documents/generated/x.docx", b"x", "application/test")
    assert fake_storage.calls == []
