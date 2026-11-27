"""Regression tests for audit findings 1.1, 1.2, 1.3 and 1.9 (audit tests Q1-02 to Q1-04).

1.1: vision OCR ran only when the whole PDF had fewer than 50 characters of
text, so scanned pages in a PDF with one text page were dropped silently (Q1-02).
1.2: the vision answer was not checked against the pages sent (Q1-03).
1.3: for a duplicate page number only the longer text was kept (Q1-04).
1.9: a PDF above the 49 MB vision limit failed as a whole.

Fix: extract_pdf decides per page, sends only the pages that need OCR as
sub-PDFs in sequential batches (page count and size limit), maps the local
page numbers back and turns every loss into a German extraction warning
(document Partial).

OpenAI is mocked at the provider level, so the real pdf_vision code runs.
The fake provider identifies each page it receives by a hash of its image
data and answers like a perfect OCR with the page's marker.
"""

import base64
import hashlib
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace

import pytest
from pypdf import PdfReader, PdfWriter
from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app import models
from app.database import Base
from app.services import document_indexing, pdf_vision
from app.services.document_extraction import extract_pdf
from app.services.pdf_vision import VisionPdfExtraction, VisionPdfPage


@compiles(JSONB, "sqlite")
def _jsonb_as_sqlite_json(element, compiler, **kw):  # test-only DDL shim
    return "JSON"


FIXTURES = Path(__file__).parent / "fixtures" / "audit"
MIXED = "q1_mixed_1text_2scan.pdf"
SCANNED = "q1_scanned_3p.pdf"
TEXT_30 = "q1_text_30p.pdf"
NO_CONNECTION = "Keine Verbindung zum OpenAI-Dienst."


def _fixture(name: str) -> bytes:
    return (FIXTURES / name).read_bytes()


def _image_hash(page) -> str | None:
    resources = page.get("/Resources")
    xobjects = resources.get_object().get("/XObject") if resources is not None else None
    for reference in (xobjects.get_object().values() if xobjects is not None else []):
        xobject = reference.get_object()
        if xobject.get("/Subtype") == "/Image":
            return hashlib.sha256(xobject.get_data()).hexdigest()
    return None


class FakeVisionProvider:
    """Stands in for OpenAI: records which original pages each call received."""

    def __init__(self, source: bytes, marker: str, answer=None, max_bytes=None):
        self.originals = {}
        for page_number, page in enumerate(PdfReader(BytesIO(source)).pages, start=1):
            image_hash = _image_hash(page)
            if image_hash:
                self.originals[image_hash] = page_number
        self.marker = marker
        self.answer = answer or self.perfect
        self.max_bytes = max_bytes
        self.calls: list[list[int | None]] = []

    def text(self, original_page: int | None) -> str:
        return f"{self.marker}{original_page} Gescannter Seiteninhalt mit genug Text fuer die Erkennung."

    def perfect(self, pages):
        return [(index, self.text(original)) for index, original in enumerate(pages, start=1)]

    def analysis_model(self) -> str:
        return "test-model"

    def structured_parse(self, *, input, text_format, model=None, purpose=None):
        file_data = input[1]["content"][0]["file_data"]
        pdf = base64.b64decode(file_data.split(",", 1)[1])
        if self.max_bytes is not None and len(pdf) > self.max_bytes:
            raise ValueError("Die Datei ist zu groß für die OCR.")
        pages = [self.originals.get(_image_hash(page)) for page in PdfReader(BytesIO(pdf)).pages]
        self.calls.append(pages)
        entries = self.answer(pages)
        return SimpleNamespace(
            output_parsed=VisionPdfExtraction(
                pages=[VisionPdfPage(page_number=number, text=text) for number, text in entries]
            )
        )


def _install(monkeypatch, source: bytes, marker: str, **kwargs) -> FakeVisionProvider:
    fake = FakeVisionProvider(source, marker, **kwargs)
    monkeypatch.setattr(pdf_vision, "get_ai_provider", lambda: fake)
    return fake


def _by_page(document):
    return {section.page_number: section for section in document.sections}


def _warnings(document):
    return document.metadata.get("extraction_warnings", [])


def _single_page_size(source: bytes, page_number: int) -> int:
    writer = PdfWriter()
    writer.add_page(PdfReader(BytesIO(source)).pages[page_number - 1])
    buffer = BytesIO()
    writer.write(buffer)
    return len(buffer.getvalue())


# ---- Q1-02 / 1.1: scanned pages inside a PDF with text ----


def test_q1_02_mixed_pdf_reads_scanned_pages_by_ocr(monkeypatch):
    source = _fixture(MIXED)
    fake = _install(monkeypatch, source, "MK_MIX_P")

    document = extract_pdf(source, file_name=MIXED)

    assert fake.calls == [[2, 3]], "only the scanned pages 2-3 are sent, in one call"
    pages = _by_page(document)
    assert "MK_MIX_P1" in pages[1].text
    assert pages[1].metadata["vision_extraction"] is False
    for page_number in (2, 3):
        assert f"MK_MIX_P{page_number}" in pages[page_number].text
        assert pages[page_number].metadata == {
            "vision_extraction": True,
            "extraction_provider": "openai",
        }
    assert _warnings(document) == []
    assert document.source_type == "pdf"
    assert document.metadata["vision_extraction"] is True
    assert document.metadata["extraction_provider"] == "openai"
    assert document.metadata["vision_page_count"] == 2
    assert document.metadata["vision_call_count"] == 1


def test_q1_02_failed_ocr_keeps_text_page_and_warns(monkeypatch):
    source = _fixture(MIXED)

    def fail(pages):
        raise RuntimeError(NO_CONNECTION)

    _install(monkeypatch, source, "MK_MIX_P", answer=fail)

    document = extract_pdf(source, file_name=MIXED)

    assert "MK_MIX_P1" in _by_page(document)[1].text
    assert [section.page_number for section in document.sections] == [1]
    assert _warnings(document) == [
        f"OCR der Seiten 2–3 fehlgeschlagen ({NO_CONNECTION}); ihr Inhalt fehlt im Text."
    ]


def test_blank_page_without_image_is_not_sent_to_ocr(monkeypatch):
    writer = PdfWriter(clone_from=BytesIO(_fixture(MIXED)))
    writer.add_blank_page()
    buffer = BytesIO()
    writer.write(buffer)
    source = buffer.getvalue()
    fake = _install(monkeypatch, source, "MK_MIX_P")

    document = extract_pdf(source, file_name="mixed_with_blank.pdf")

    assert fake.calls == [[2, 3]]
    assert document.metadata["page_count"] == 4
    assert sorted(_by_page(document)) == [1, 2, 3]
    assert _warnings(document) == []


# ---- Q1-03 / 1.2: the answer is checked against the pages sent ----


@pytest.fixture
def factory():
    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )
    Base.metadata.create_all(
        engine, tables=[models.Case.__table__, models.Document.__table__, models.DocumentChunk.__table__]
    )
    yield sessionmaker(bind=engine, class_=Session, autoflush=False, expire_on_commit=False)
    engine.dispose()


@pytest.fixture
def storage(monkeypatch):
    files = SimpleNamespace(payload=b"")
    monkeypatch.setattr(document_indexing, "download_object", lambda path: files.payload)
    monkeypatch.setattr(
        document_indexing, "create_embeddings", lambda texts: [[0.0] * 1536 for _ in texts]
    )
    monkeypatch.setattr(document_indexing, "embedding_model", lambda: "test-embedding")
    return files


def _index(factory, *, file_name: str):
    with factory() as db:
        db.add(models.Document(
            id=1, file_name=file_name, storage_path=f"documents/{file_name}",
            content_type="application/pdf", file_size=100,
            processing_status="Pending", embedding_status="Pending", chunk_count=0,
        ))
        db.commit()
        document_indexing.index_document(document=db.get(models.Document, 1), db=db)
    with factory() as db:
        document = db.get(models.Document, 1)
        chunks = [
            row.content
            for row in db.query(models.DocumentChunk).filter_by(document_id=1).order_by(models.DocumentChunk.chunk_index)
        ]
        return document, chunks


def test_q1_03_missing_page_in_ocr_answer_makes_document_partial(monkeypatch, factory, storage):
    source = _fixture(SCANNED)
    fake = _install(
        monkeypatch, source, "MK_SCAN_P",
        answer=lambda pages: [
            (index, f"MK_SCAN_P{original} Gescannter Seiteninhalt mit genug Text.")
            for index, original in enumerate(pages, start=1)
            if original != 2
        ],
    )
    storage.payload = source

    document, chunks = _index(factory, file_name=SCANNED)

    assert len(fake.calls) == 1
    assert document.processing_status == "Partial"
    assert document.processing_error == "Seite 2 fehlt in der OCR-Antwort; ihr Inhalt fehlt im Text."
    text = "\n".join(chunks)
    assert "MK_SCAN_P1" in text and "MK_SCAN_P3" in text


def test_q1_03_unknown_page_number_is_warned_and_text_kept(monkeypatch):
    source = _fixture(SCANNED)

    def renumber_page_two(pages):
        return [
            (7 if original == 2 else index, f"MK_SCAN_P{original} Gescannter Seiteninhalt.")
            for index, original in enumerate(pages, start=1)
        ]

    _install(monkeypatch, source, "MK_SCAN_P", answer=renumber_page_two)

    document = extract_pdf(source, file_name=SCANNED)

    assert _warnings(document) == [
        "Die OCR-Antwort für die Seiten 1–3 enthielt die unbekannte Seitennummer 7; "
        "der Text wurde ohne Seitenzuordnung übernommen.",
        "Seite 2 fehlt in der OCR-Antwort; ihr Inhalt fehlt im Text.",
    ]
    unmapped = [section for section in document.sections if section.page_number is None]
    assert len(unmapped) == 1
    assert "MK_SCAN_P2" in unmapped[0].text
    assert unmapped[0].metadata["vision_unmapped_page_number"] == 7
    pages = _by_page(document)
    assert "MK_SCAN_P1" in pages[1].text and "MK_SCAN_P3" in pages[3].text


def test_empty_page_in_ocr_answer_counts_as_returned(monkeypatch):
    source = _fixture(SCANNED)
    fake = _install(monkeypatch, source, "MK_SCAN_P")
    fake.answer = lambda pages: [
        (index, "" if original == 2 else fake.text(original))
        for index, original in enumerate(pages, start=1)
    ]

    document = extract_pdf(source, file_name=SCANNED)

    assert _warnings(document) == []
    assert sorted(_by_page(document)) == [1, 3]


# ---- Q1-04 / 1.3: duplicate page numbers keep both texts ----


def test_q1_04_duplicate_page_number_keeps_both_texts(monkeypatch):
    source = _fixture(SCANNED)
    _install(
        monkeypatch, source, "MK_SCAN_P",
        answer=lambda pages: [
            (1 if original == 2 else index, f"MK_SCAN_P{original} Gescannter Seiteninhalt.")
            for index, original in enumerate(pages, start=1)
        ],
    )

    document = extract_pdf(source, file_name=SCANNED)

    page_one = _by_page(document)[1].text
    assert "MK_SCAN_P1" in page_one and "MK_SCAN_P2" in page_one
    assert _warnings(document) == ["Seite 2 fehlt in der OCR-Antwort; ihr Inhalt fehlt im Text."]


def test_q1_04_page_answered_in_two_parts_keeps_both_parts(monkeypatch):
    source = _fixture(SCANNED)
    first = "MK_SCAN_P1 erster Teil der Seite mit Briefkopf und Anschrift."
    second = "MK_TEIL_ZWEI zweiter Teil der Seite mit Unterschrift."

    def split_page_one(pages):
        return [
            (1, first),
            (1, second),
            (1, first),  # exact repeat: merged, not duplicated
            (2, "MK_SCAN_P2 Gescannter Seiteninhalt."),
            (3, "MK_SCAN_P3 Gescannter Seiteninhalt."),
        ]

    _install(monkeypatch, source, "MK_SCAN_P", answer=split_page_one)

    document = extract_pdf(source, file_name=SCANNED)

    assert _by_page(document)[1].text == f"{first}\n\n{second}"
    assert _warnings(document) == []


# ---- Batching: page count limit and mapping back ----


def test_ocr_batches_map_local_page_numbers_back(monkeypatch):
    source = _fixture(SCANNED)
    monkeypatch.setattr(pdf_vision, "MAX_VISION_PAGES_PER_CALL", 2, raising=False)
    fake = _install(monkeypatch, source, "MK_SCAN_P")

    document = extract_pdf(source, file_name=SCANNED)

    assert fake.calls == [[1, 2], [3]]
    pages = _by_page(document)
    for page_number in (1, 2, 3):
        assert f"MK_SCAN_P{page_number}" in pages[page_number].text
    assert document.source_type == "pdf_vision"
    assert document.metadata["vision_call_count"] == 2
    assert _warnings(document) == []


# ---- 1.9: a page above the vision size limit ----


def test_q1_09_page_above_vision_limit_is_warned_not_failed(monkeypatch):
    source = _fixture(SCANNED)
    sizes = {page: _single_page_size(source, page) for page in (1, 2, 3)}
    limit = min(sizes.values())
    too_large = [page for page, size in sizes.items() if size > limit]
    assert too_large, "fixture pages must differ in size for this test"
    monkeypatch.setattr(pdf_vision, "MAX_VISION_PDF_BYTES", limit, raising=False)
    fake = _install(monkeypatch, source, "MK_SCAN_P", max_bytes=limit)

    document = extract_pdf(source, file_name=SCANNED)

    sent = sorted(page for call in fake.calls for page in call)
    assert sent == [page for page in (1, 2, 3) if page not in too_large]
    warnings = _warnings(document)
    assert len(warnings) == len(too_large)
    for page, warning in zip(too_large, warnings):
        assert warning.startswith(f"Seite {page} ist mit ")
        assert "größer als das OCR-Limit" in warning
        assert warning.endswith("ihr Inhalt fehlt im Text.")
    for page in sent:
        assert f"MK_SCAN_P{page}" in _by_page(document)[page].text


# ---- Kept behaviour ----


def test_q1_01_text_pdf_never_calls_vision(monkeypatch):
    source = _fixture(TEXT_30)
    fake = _install(monkeypatch, source, "MK_UNUSED")

    document = extract_pdf(source, file_name=TEXT_30)

    assert fake.calls == []
    assert document.source_type == "pdf"
    assert document.metadata == {"page_count": 30, "vision_extraction": False}
    pages = _by_page(document)
    assert sorted(pages) == list(range(1, 31))
    for page_number in range(1, 31):
        assert f"MK_PDF_P{page_number:04d}" in pages[page_number].text
        assert pages[page_number].metadata == {"vision_extraction": False}


def test_pdf_without_usable_text_still_fails_when_nothing_is_read(monkeypatch):
    writer = PdfWriter()
    writer.add_blank_page(width=595, height=842)
    writer.add_blank_page(width=595, height=842)
    buffer = BytesIO()
    writer.write(buffer)
    source = buffer.getvalue()
    fake = _install(
        monkeypatch, source, "MK_BLANK",
        answer=lambda pages: [(index, "") for index in range(1, len(pages) + 1)],
    )

    with pytest.raises(ValueError, match="Kein lesbarer Text erkannt."):
        extract_pdf(source, file_name="leer.pdf")

    assert fake.calls == [[None, None]], "all pages go to OCR, as before"


def test_scanned_pdf_fails_as_before_when_every_ocr_call_fails(monkeypatch):
    source = _fixture(SCANNED)

    def fail(pages):
        raise RuntimeError(NO_CONNECTION)

    _install(monkeypatch, source, "MK_SCAN_P", answer=fail)

    with pytest.raises(RuntimeError, match=NO_CONNECTION):
        extract_pdf(source, file_name=SCANNED)


# ---- Helpers ----


def test_pages_label_compresses_ranges():
    from app.services.document_extraction import _pages_label

    assert _pages_label([2]) == "Seite 2"
    assert _pages_label([7, 2, 3, 4]) == "Seiten 2–4, 7"
    assert _pages_label([11, 12]) == "Seiten 11–12"


def test_page_image_detection_follows_forms_and_stops_on_cycles():
    from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

    from app.services.document_extraction import _page_has_image

    writer = PdfWriter()
    page = writer.add_blank_page(width=100, height=100)
    form = DecodedStreamObject()
    form[NameObject("/Subtype")] = NameObject("/Form")
    form_xobjects = DictionaryObject({NameObject("/Self"): form})
    form[NameObject("/Resources")] = DictionaryObject({NameObject("/XObject"): form_xobjects})
    page[NameObject("/Resources")] = DictionaryObject(
        {NameObject("/XObject"): DictionaryObject({NameObject("/Fm0"): form})}
    )
    assert _page_has_image(page) is False

    image = DecodedStreamObject()
    image[NameObject("/Subtype")] = NameObject("/Image")
    form_xobjects[NameObject("/Im0")] = image
    assert _page_has_image(page) is True


def test_page_image_detection_finds_inline_image():
    from pypdf.generic import DecodedStreamObject

    from app.services.document_extraction import _page_has_image

    writer = PdfWriter()
    page = writer.add_blank_page(width=100, height=100)
    contents = DecodedStreamObject()
    contents.set_data(b"q 100 0 0 100 0 0 cm\nBI /W 1 /H 1 /CS /G /BPC 8 ID \x00 EI\nQ")
    page.replace_contents(contents)
    assert _page_has_image(page) is True


def test_unreadable_page_counts_as_having_an_image():
    from app.services.document_extraction import _page_has_image

    class Broken:
        def get(self, key):
            raise ValueError("kaputt")

    assert _page_has_image(Broken()) is True
