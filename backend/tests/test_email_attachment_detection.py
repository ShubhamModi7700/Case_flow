"""Regression tests for audit findings 2.3 and 2.4 (audit tests Q2-04, Q2-05, Q2-07, Q2-08).

2.3: ``extract_eml`` treated a part as attachment only with a file name or
``Content-Disposition: attachment``. An inline PDF or a text/calendar part
without a name was neither body nor attachment and was lost silently (Q2-07,
Q2-08).

2.4: the attachment format was decided only by the file extension. A PDF
without file name (Q2-04) or with a name without extension (Q2-05) was
rejected as "Format unbekannt" although its Content-Type was application/pdf.

Fix: every leaf part that is not body text becomes an attachment; unnamed
parts get a readable generated name. When the name has no known extension,
the format is detected from magic bytes and the Content-Type; unknown binary
data is never indexed as text. Small unnamed images referenced from the HTML
body via "cid:" (signature logos) are skipped without budget, with a note
instead of a warning (see test_email_image_notes.py for audit 2.7/2.8).

Controls Q2-06 (e05), Q2-12 (e13) and Q2-13 (e14) must keep working.
"""

import json
import zipfile
from email import policy
from email.message import EmailMessage
from email.parser import BytesParser
from io import BytesIO
from pathlib import Path
from unittest.mock import patch

import pytest
from docx import Document as WordDocument
from openpyxl import Workbook

from app.services import document_indexing
from app.services.document_indexing import prepare_document_chunks

FIXTURES = Path(__file__).parent / "fixtures" / "audit"
MANIFEST = json.loads((FIXTURES / "manifest.json").read_text(encoding="utf-8"))
PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
OLE_MAGIC = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"


def _fixture(name: str) -> bytes:
    return (FIXTURES / name).read_bytes()


def _fixture_pdf(name: str = "q2_e14_inline_pdf_named.eml") -> bytes:
    """Text-layer PDF (MK_E14_INLINE_NAMED) taken from a fixture with the stdlib parser."""
    message = BytesParser(policy=policy.default).parsebytes(_fixture(name))
    return next(
        part.get_payload(decode=True)
        for part in message.walk()
        if part.get_content_type() == "application/pdf"
    )


def _text(prepared) -> str:
    return "\n".join(item["content"] for item in prepared)


def _chunks_of(prepared, attachment_name: str):
    return [
        item for item in prepared
        if item["metadata"].get("attachment_filename") == attachment_name
    ]


def _mail_notes(prepared) -> list[str]:
    mail_chunk = next(item for item in prepared if not item["metadata"]["is_attachment"])
    return mail_chunk["metadata"].get("processing_notes", [])


def _attachment_names(prepared) -> set[str]:
    return {
        item["metadata"]["attachment_filename"]
        for item in prepared
        if item["metadata"].get("is_attachment")
    }


def _mail() -> EmailMessage:
    message = EmailMessage()
    message["From"] = "kanzlei@example.test"
    message["To"] = "empfaenger@example.test"
    message["Subject"] = "Anlagen"
    message.set_content("MK_MAIL_BODY Anbei die Unterlagen.")
    return message


@pytest.fixture
def openai_calls():
    """No real OpenAI call; OCR returns a marker, scanned-PDF vision must not run."""
    with patch(
        "app.services.document_extraction.extract_image_with_openai",
        return_value="MK_OCR_TEXT Bildinhalt",
    ) as ocr, patch(
        "app.services.document_extraction.extract_scanned_pdf_with_openai"
    ) as vision:
        yield ocr
        vision.assert_not_called()


# ---- Audit regressions ----


def test_q2_04_pdf_without_filename_is_indexed_with_generated_name(openai_calls):
    prepared, warnings = prepare_document_chunks(
        file_name="q2_e03_pdf_without_filename.eml",
        content=_fixture("q2_e03_pdf_without_filename.eml"),
    )

    assert warnings == []
    assert "MK_E3_BODY" in _text(prepared)
    assert "Anhänge: Anhang_ohne_Namen_1.pdf" in _text(prepared)
    chunks = _chunks_of(prepared, "Anhang_ohne_Namen_1.pdf")
    assert chunks and chunks[0]["source_type"] == "pdf"
    assert "MK_E3_NONAME" in _text(chunks)
    openai_calls.assert_not_called()


def test_q2_05_pdf_name_without_extension_is_detected_and_name_kept(openai_calls):
    prepared, warnings = prepare_document_chunks(
        file_name="q2_e04_pdf_without_extension.eml",
        content=_fixture("q2_e04_pdf_without_extension.eml"),
    )

    assert warnings == []
    assert "MK_E4_BODY" in _text(prepared)
    chunks = _chunks_of(prepared, "Rechnung_2026_11")
    assert chunks and chunks[0]["source_type"] == "pdf"
    assert "MK_E4_NOEXT" in _text(chunks)


def test_q2_07_inline_pdf_without_name_becomes_attachment(openai_calls):
    prepared, warnings = prepare_document_chunks(
        file_name="q2_e06_inline_pdf_without_name.eml",
        content=_fixture("q2_e06_inline_pdf_without_name.eml"),
    )

    assert warnings == []
    assert "MK_E6_BODY" in _text(prepared)
    chunks = _chunks_of(prepared, "Anhang_ohne_Namen_1.pdf")
    assert chunks and chunks[0]["source_type"] == "pdf"
    assert "MK_E6_INLINE" in _text(chunks)


def test_q2_08_calendar_part_is_indexed_as_text(openai_calls):
    prepared, warnings = prepare_document_chunks(
        file_name="q2_e07_calendar.eml",
        content=_fixture("q2_e07_calendar.eml"),
    )

    assert warnings == []
    assert "MK_E7_BODY" in _text(prepared)
    assert "Anhänge: Kalendereinladung_1.ics" in _text(prepared)
    chunks = _chunks_of(prepared, "Kalendereinladung_1.ics")
    assert chunks and chunks[0]["source_type"] == "ics"
    assert "SUMMARY:MK_E7_ICS Gerichtstermin" in _text(chunks)


# ---- Controls (passed before the fix, must keep passing) ----


@pytest.mark.parametrize(
    ("fixture_name", "expected_names"),
    [
        ("q2_e05_encoded_filenames.eml", {"Prüfbericht_Größe_ä.pdf", "Kündigung_Müller.pdf"}),
        ("q2_e13_eml_octet_stream.eml", {"original.eml", "inner_anlage.pdf"}),
        ("q2_e14_inline_pdf_named.eml", {"Protokoll.pdf"}),
    ],
)
def test_control_fixtures_keep_all_markers_and_names(openai_calls, fixture_name, expected_names):
    prepared, warnings = prepare_document_chunks(
        file_name=fixture_name, content=_fixture(fixture_name)
    )

    assert warnings == []
    text = _text(prepared)
    for marker in MANIFEST[fixture_name]["markers"]:
        assert marker in text
    assert _attachment_names(prepared) == expected_names


# ---- Format detection for names without extension (2.4) ----


def test_extensionless_png_with_octet_stream_is_ocr_indexed_under_its_name(openai_calls):
    message = _mail()
    message.add_attachment(
        PNG_MAGIC + b"\x00" * 20_000, maintype="application", subtype="octet-stream", filename="Scan"
    )

    prepared, warnings = prepare_document_chunks(file_name="scan.eml", content=message.as_bytes())

    assert warnings == []
    chunks = _chunks_of(prepared, "Scan")
    assert chunks and chunks[0]["source_type"] == "image_ocr"
    assert "MK_OCR_TEXT" in _text(chunks)
    assert openai_calls.call_args.kwargs["file_name"] == "Scan.png"


def _docx_bytes() -> bytes:
    document = WordDocument()
    document.add_paragraph("MK_OFFICE_DOCX Vertragsentwurf")
    buffer = BytesIO()
    document.save(buffer)
    return buffer.getvalue()


def _xlsx_bytes() -> bytes:
    workbook = Workbook()
    workbook.active["A1"] = "MK_OFFICE_XLSX Kostenaufstellung"
    buffer = BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


@pytest.mark.parametrize(
    ("payload_factory", "expected_name", "marker"),
    [
        (_docx_bytes, "Anhang_ohne_Namen_1.docx", "MK_OFFICE_DOCX"),
        (_xlsx_bytes, "Anhang_ohne_Namen_1.xlsx", "MK_OFFICE_XLSX"),
    ],
)
def test_unnamed_office_file_as_octet_stream_is_detected_by_zip_content(
    openai_calls, payload_factory, expected_name, marker
):
    message = _mail()
    message.add_attachment(payload_factory(), maintype="application", subtype="octet-stream")

    prepared, warnings = prepare_document_chunks(file_name="office.eml", content=message.as_bytes())

    assert warnings == []
    assert marker in _text(_chunks_of(prepared, expected_name))


def test_declared_pdf_with_non_pdf_bytes_is_rejected_with_warning(openai_calls):
    message = _mail()
    message.add_attachment(b"kein PDF " * 100, maintype="application", subtype="pdf")

    prepared, warnings = prepare_document_chunks(file_name="falsch.eml", content=message.as_bytes())

    assert warnings == [
        "Anhang Anhang_ohne_Namen_1: Format unbekannt (application/pdf) wird nicht indexiert."
    ]
    assert _attachment_names(prepared) == set()


def test_unknown_binary_is_never_indexed_as_text(openai_calls):
    message = _mail()
    message.add_attachment(bytes(range(256)) * 40, maintype="application", subtype="octet-stream")

    prepared, warnings = prepare_document_chunks(file_name="binaer.eml", content=message.as_bytes())

    assert warnings == [
        "Anhang Anhang_ohne_Namen_1: Format unbekannt (application/octet-stream) wird nicht indexiert."
    ]
    assert _attachment_names(prepared) == set()


def test_declared_text_with_binary_content_is_not_indexed_as_text(openai_calls):
    message = _mail()
    message.add_attachment(
        bytes(range(256)) * 40, maintype="text", subtype="plain", filename="daten"
    )

    prepared, warnings = prepare_document_chunks(file_name="daten.eml", content=message.as_bytes())

    assert warnings == ["Anhang daten: Format unbekannt (text/plain) wird nicht indexiert."]
    assert _attachment_names(prepared) == set()


def _plain_zip_bytes() -> bytes:
    buffer = BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("unterlagen/brief.txt", "Inhalt")
    return buffer.getvalue()


@pytest.mark.parametrize(
    ("file_name", "content", "content_type", "expected"),
    [
        ("", b"\xff\xd8\xff\xe0" + b"0" * 100, None, ".jpg"),
        ("", b"RIFF\x24\x00\x00\x00WEBPVP8 " + b"0" * 100, "application/octet-stream", ".webp"),
        ("", b"%PDF-1.4\n" + b"0" * 100, "image/png", ".pdf"),
        (
            "",
            OLE_MAGIC + b"\x00" * 512 + "__properties_version1.0".encode("utf-16-le"),
            "application/octet-stream",
            ".msg",
        ),
        ("", OLE_MAGIC + b"\x00" * 512, "application/msword", None),
        ("", _plain_zip_bytes(), "application/zip", None),
        ("invoice_scan.jpg", b"x" * 100, None, ".jpg"),
        ("bericht.pdf", PNG_MAGIC + b"0" * 100, "image/png", ".pdf"),
        ("", b"BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n", "text/calendar; charset=utf-8", ".ics"),
        ("", b"\xff\xfeT\x00e\x00x\x00t\x00", "text/plain", ".txt"),
        ("", bytes(range(256)), "text/plain", None),
        ("", bytes(range(256)), None, None),
        ("", b"0\x82\x01\x00", "application/pkcs7-signature", ".p7s"),
    ],
)
def test_detect_document_format(file_name, content, content_type, expected):
    from app.services.document_extraction import detect_document_format

    assert (
        detect_document_format(file_name=file_name, content=content, content_type=content_type)
        == expected
    )


# ---- Existing limits and rules apply to newly recognised parts ----


def test_size_limit_applies_to_unnamed_inline_pdf(openai_calls, monkeypatch):
    monkeypatch.setattr(document_indexing, "MAX_ATTACHMENT_BYTES", 100)

    prepared, warnings = prepare_document_chunks(
        file_name="q2_e06_inline_pdf_without_name.eml",
        content=_fixture("q2_e06_inline_pdf_without_name.eml"),
    )

    assert len(warnings) == 1
    assert warnings[0].startswith("Anhang Anhang_ohne_Namen_1.pdf: ")
    assert "überschreitet das konfigurierte Limit" in warnings[0]
    assert _attachment_names(prepared) == set()


def test_count_budget_applies_to_unnamed_pdfs(openai_calls, monkeypatch):
    monkeypatch.setattr(document_indexing, "MAX_ATTACHMENT_COUNT", 1)
    message = _mail()
    message.add_attachment(_fixture_pdf(), maintype="application", subtype="pdf")
    message.add_attachment(_fixture_pdf(), maintype="application", subtype="pdf")

    prepared, warnings = prepare_document_chunks(file_name="zwei.eml", content=message.as_bytes())

    assert warnings == [
        "Anhang Anhang_ohne_Namen_2.pdf: Gesamtlimit für Anzahl oder Datenmenge erreicht."
    ]
    assert _attachment_names(prepared) == {"Anhang_ohne_Namen_1.pdf"}


def test_depth_limit_applies_to_unnamed_inline_pdf(openai_calls, monkeypatch):
    monkeypatch.setattr(document_indexing, "MAX_ATTACHMENT_DEPTH", 0)

    prepared, warnings = prepare_document_chunks(
        file_name="q2_e06_inline_pdf_without_name.eml",
        content=_fixture("q2_e06_inline_pdf_without_name.eml"),
    )

    assert warnings == [
        "Anhänge in q2_e06_inline_pdf_without_name.eml wurden ab Tiefe 0 nicht weiter verarbeitet."
    ]


def test_unnamed_signature_part_follows_p7s_rule(openai_calls):
    message = _mail()
    message.add_attachment(b"0\x82\x01\x00" + b"\x01" * 64, maintype="application", subtype="pkcs7-signature")

    prepared, warnings = prepare_document_chunks(file_name="signiert.eml", content=message.as_bytes())

    # A note, not a warning: the signature holds no content of the email.
    assert warnings == []
    assert _mail_notes(prepared) == [
        "Anhang Anhang_ohne_Namen_1.p7s: Signaturdatei wird nicht als Text indexiert."
    ]
    assert _attachment_names(prepared) == set()


def test_unnamed_small_image_without_cid_goes_through_image_filter(openai_calls):
    message = _mail()
    message.add_attachment(PNG_MAGIC + b"\x00" * 2_000, maintype="image", subtype="png")

    prepared, warnings = prepare_document_chunks(file_name="bild.eml", content=message.as_bytes())

    assert warnings == []
    assert _mail_notes(prepared) == [
        "Anhang Anhang_ohne_Namen_1.png: Bild nicht per OCR verarbeitet "
        "(2008 Bytes, Abmessungen nicht lesbar)."
    ]
    openai_calls.assert_not_called()


# ---- Unnamed images embedded in the HTML body (signature logos) ----


def _mail_with_embedded_image(image_bytes: bytes, *, with_pdf: bool) -> bytes:
    message = _mail()
    message.add_alternative(
        "<html><body><p>MK_MAIL_BODY Anbei die Unterlagen.</p>"
        '<img src="cid:logo@kanzlei.test"></body></html>',
        subtype="html",
    )
    html_part = message.get_payload()[1]
    html_part.add_related(image_bytes, maintype="image", subtype="png", cid="<logo@kanzlei.test>")
    if with_pdf:
        message.add_attachment(_fixture_pdf(), maintype="application", subtype="pdf")
    return message.as_bytes()


def test_small_embedded_logo_is_skipped_without_warning_and_budget(openai_calls, monkeypatch):
    monkeypatch.setattr(document_indexing, "MAX_ATTACHMENT_COUNT", 1)
    payload = _mail_with_embedded_image(PNG_MAGIC + b"\x00" * 2_000, with_pdf=True)

    prepared, warnings = prepare_document_chunks(file_name="logo.eml", content=payload)

    assert warnings == []
    openai_calls.assert_not_called()
    # The logo is the first non-body leaf, the PDF the second.
    assert _attachment_names(prepared) == {"Anhang_ohne_Namen_2.pdf"}
    assert "MK_E14_INLINE_NAMED" in _text(_chunks_of(prepared, "Anhang_ohne_Namen_2.pdf"))
    mail_chunk = next(item for item in prepared if not item["metadata"]["is_attachment"])
    assert "Anhänge: Anhang_ohne_Namen_2.pdf" in mail_chunk["content"]
    assert "Eingebettetes_Bild" not in mail_chunk["content"]
    assert mail_chunk["metadata"]["embedded_images"] == ["Eingebettetes_Bild_1.png"]


def test_large_embedded_image_is_ocr_indexed(openai_calls):
    payload = _mail_with_embedded_image(PNG_MAGIC + b"\x00" * 20_000, with_pdf=False)

    prepared, warnings = prepare_document_chunks(file_name="screenshot.eml", content=payload)

    assert warnings == []
    chunks = _chunks_of(prepared, "Eingebettetes_Bild_1.png")
    assert chunks and chunks[0]["source_type"] == "image_ocr"
    assert "MK_OCR_TEXT" in _text(chunks)
