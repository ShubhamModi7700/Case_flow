"""Consolidated regression tests; original test functions preserved.

Sources: test_attachment_indexing.py, test_document_preview_route.py, test_email_html_fallback.py
"""


# ---- From test_attachment_indexing.py ----
from email.message import EmailMessage
from io import BytesIO
from unittest.mock import patch

from docx import Document as WordDocument

from app.services.case_qa import build_sources
from app.services.document_indexing import prepare_document_chunks


def _docx_bytes(text: str) -> bytes:
    document = WordDocument()
    document.add_paragraph(text)
    buffer = BytesIO()
    document.save(buffer)
    return buffer.getvalue()


def _email_with_attachment(*, attachment_name: str, attachment_bytes: bytes) -> bytes:
    message = EmailMessage()
    message["From"] = "kanzlei@example.com"
    message["To"] = "empfaenger@example.com"
    message["Subject"] = "Übergabe Buchhaltungsunterlagen"
    message["Date"] = "Fri, 26 Sep 2025 10:30:00 +0200"
    message.set_content("Anbei übersenden wir die Buchhaltungsunterlagen.")
    message.add_attachment(
        attachment_bytes,
        maintype="application",
        subtype="vnd.openxmlformats-officedocument.wordprocessingml.document",
        filename=attachment_name,
    )
    return message.as_bytes()


def test_eml_attachment_content_is_flattened_with_provenance():
    payload = _email_with_attachment(
        attachment_name="Buchhaltung_2025.docx",
        attachment_bytes=_docx_bytes("Kontenblätter und Buchungsjournal wurden übergeben."),
    )

    prepared, warnings = prepare_document_chunks(
        file_name="Mail_26-09-2025.eml",
        content=payload,
    )

    assert warnings == []
    assert any("Anbei übersenden" in item["content"] for item in prepared)

    attachment_chunks = [
        item
        for item in prepared
        if item["metadata"].get("is_attachment") is True
    ]
    assert attachment_chunks
    attachment = attachment_chunks[0]
    assert "Kontenblätter" in attachment["content"]
    assert attachment["metadata"]["source_filename"] == "Buchhaltung_2025.docx"
    assert attachment["metadata"]["parent_filename"] == "Mail_26-09-2025.eml"
    assert attachment["metadata"]["root_email_filename"] == "Mail_26-09-2025.eml"
    assert attachment["metadata"]["sender"] == "kanzlei@example.com"
    assert "26 Sep 2025" in attachment["metadata"]["document_date"]


def test_build_sources_exposes_attachment_as_individual_citable_source():
    chunks = [
        {
            "chunk_id": 501,
            "document_id": 12,
            "file_name": "Mail_26-09-2025.eml",
            "content": "Kontenblätter und Buchungsjournal wurden übergeben.",
            "page_number": None,
            "sheet_name": None,
            "email_section": None,
            "metadata": {
                "source_filename": "Buchhaltung_2025.docx",
                "is_attachment": True,
                "parent_filename": "Mail_26-09-2025.eml",
                "root_email_filename": "Mail_26-09-2025.eml",
                "attachment_depth": 1,
                "sender": "kanzlei@example.com",
                "document_date": "Fri, 26 Sep 2025 10:30:00 +0200",
            },
        }
    ]

    sources = build_sources(chunks)

    assert sources[0]["source_id"] == "S1"
    assert sources[0]["filename"] == "Buchhaltung_2025.docx"
    assert sources[0]["is_attachment"] is True
    assert sources[0]["parent_filename"] == "Mail_26-09-2025.eml"


def _email_with_image_attachment(*, attachment_name: str, attachment_bytes: bytes) -> bytes:
    message = EmailMessage()
    message["From"] = "kanzlei@example.com"
    message["To"] = "empfaenger@example.com"
    message["Subject"] = "Bildanlage"
    message.set_content("Anbei die Bildanlage.")
    subtype = "png" if attachment_name.lower().endswith(".png") else "jpeg"
    message.add_attachment(
        attachment_bytes,
        maintype="image",
        subtype=subtype,
        filename=attachment_name,
    )
    return message.as_bytes()


def test_case_relevant_image_attachment_is_ocr_indexed():
    payload = _email_with_image_attachment(
        attachment_name="invoice_scan.jpg",
        attachment_bytes=b"x" * 20_000,
    )

    with patch(
        "app.services.document_extraction.extract_image_with_openai",
        return_value="Rechnungsnummer: 12345\nBetrag: 5.000 EUR",
    ):
        prepared, warnings = prepare_document_chunks(
            file_name="invoice-mail.eml",
            content=payload,
        )

    assert warnings == []
    ocr_chunks = [item for item in prepared if item["source_type"] == "image_ocr"]
    assert ocr_chunks
    assert "Rechnungsnummer: 12345" in ocr_chunks[0]["content"]
    assert ocr_chunks[0]["metadata"]["is_attachment"] is True
    assert ocr_chunks[0]["metadata"]["attachment_filename"] == "invoice_scan.jpg"
    assert ocr_chunks[0]["metadata"]["ocr"] is True


def test_image001_attachment_is_not_skipped_by_name():
    # Audit 2.7: "image<digits>" used to be skipped by name. A real attachment
    # not referenced from the HTML body is decided by size only; signature
    # logos are covered in test_email_image_notes.py.
    payload = _email_with_image_attachment(
        attachment_name="image001.png",
        attachment_bytes=b"x" * 30_000,
    )

    with patch(
        "app.services.document_extraction.extract_image_with_openai",
        return_value="Schadensbild Fahrzeugfront",
    ) as ocr:
        prepared, warnings = prepare_document_chunks(
            file_name="scan-mail.eml",
            content=payload,
        )

    assert warnings == []
    ocr.assert_called_once()
    ocr_chunks = [item for item in prepared if item["source_type"] == "image_ocr"]
    assert ocr_chunks and ocr_chunks[0]["metadata"]["attachment_filename"] == "image001.png"


# ---- From test_document_preview_route.py ----
from io import BytesIO
from docx import Document
from openpyxl import Workbook
from app.routes.documents import _preview_html


def test_word_preview_escapes_document_content():
    doc = Document()
    doc.add_paragraph('<script>alert("x")</script>')
    buffer = BytesIO()
    doc.save(buffer)
    output = _preview_html("test.docx", buffer.getvalue())
    assert "&lt;script&gt;" in output
    assert "<script>" not in output


def test_excel_preview_escapes_cells():
    book = Workbook()
    book.active["A1"] = "<unsafe>"
    buffer = BytesIO()
    book.save(buffer)
    output = _preview_html("test.xlsx", buffer.getvalue())
    assert "&lt;unsafe&gt;" in output
    assert "<unsafe>" not in output


# ---- From test_email_html_fallback.py ----
from email.message import EmailMessage

from app.services.document_extraction import extract_eml


def test_html_only_email_is_searchable_and_ignores_scripts():
    message = EmailMessage()
    message['Subject'] = 'Delivery'
    message.set_content('<html><body><p>Delivery agreed for 30 April.</p><script>secret code</script></body></html>', subtype='html')
    extracted = extract_eml(message.as_bytes())
    assert 'Delivery agreed for 30 April.' in extracted.sections[0].text
    assert 'secret code' not in extracted.sections[0].text


def test_plain_text_preferred_over_html_alternative():
    # Audit 2.1: plain text stays the main body; HTML-only lines are appended once.
    message = EmailMessage()
    message.set_content('Original plain text')
    message.add_alternative('<p>HTML duplicate</p>', subtype='html')
    extracted = extract_eml(message.as_bytes())
    text = extracted.sections[0].text
    heading = 'Zusätzlich nur in der HTML-Fassung:'
    assert text.index('Original plain text') < text.index(heading) < text.index('HTML duplicate')
    assert text.count('HTML duplicate') == 1

