"""Regression tests for audit finding 2.2 (audit tests Q2-02, Q2-03, Q2-14).

``extract_eml`` walked into message/rfc822 parts. The body of a forwarded
message was merged into the outer mail, its From, Subject and Date were lost,
and its attachments were attributed to the outer mail with depth 1.

Fix: a forwarded message is an attachment that is itself an email. It is
serialised and extracted recursively by ``extract_eml`` with its own header
block; its attachments get the forwarded message as parent and the correct
depth. A given file name is kept, otherwise the name is built from the inner
subject. The existing depth, count and size limits apply.

Control Q2-12 (e13, an .eml attached as application/octet-stream) must keep
working and now shows the same provenance pattern as a forwarded message.
"""

import json
from email import policy
from email.message import EmailMessage
from email.parser import BytesParser
from pathlib import Path
from unittest.mock import patch

import pytest

from app.services import document_indexing
from app.services.document_indexing import prepare_document_chunks

FIXTURES = Path(__file__).parent / "fixtures" / "audit"
MANIFEST = json.loads((FIXTURES / "manifest.json").read_text(encoding="utf-8"))
E02 = "q2_e02_forward_rfc822.eml"
E02B = "q2_e02b_forward_rfc822_named.eml"
E13 = "q2_e13_eml_octet_stream.eml"
E02_GENERATED_NAME = "MK_E2_INNER_SUBJECT Originalnachricht.eml"
INNER_FROM = "MK_E2_INNER_FROM <inner.sender@example.test>"
INNER_SUBJECT = "MK_E2_INNER_SUBJECT Originalnachricht"
HTML_SUPPLEMENT_HEADING = "Zusätzlich nur in der HTML-Fassung:"


def _fixture(name: str) -> bytes:
    return (FIXTURES / name).read_bytes()


def _inner_pdf() -> bytes:
    """Text-layer PDF (MK_E2_INNER_PDF) taken from e02 with the stdlib parser."""
    message = BytesParser(policy=policy.default).parsebytes(_fixture(E02))
    return next(
        part.get_payload(decode=True)
        for part in message.walk()
        if part.get_content_type() == "application/pdf"
    )


def _text(prepared) -> str:
    return "\n".join(item["content"] for item in prepared)


def _outer_chunks(prepared):
    return [item for item in prepared if not item["metadata"]["is_attachment"]]


def _chunks_of(prepared, attachment_name: str):
    return [
        item for item in prepared
        if item["metadata"].get("attachment_filename") == attachment_name
    ]


def _mail(sender: str, subject: str | None, body: str) -> EmailMessage:
    message = EmailMessage()
    message["From"] = sender
    message["To"] = "empfaenger@example.test"
    if subject is not None:
        message["Subject"] = subject
    message.set_content(body)
    return message


def _outer_with(inner: EmailMessage, **attachment_kwargs) -> bytes:
    outer = _mail("absender@example.test", "Weiterleitung", "MK_OUTER_BODY siehe Anlage")
    outer.add_attachment(inner, **attachment_kwargs)
    return outer.as_bytes()


@pytest.fixture
def openai_calls():
    """No real OpenAI call; OCR and scanned-PDF vision must not run."""
    with patch(
        "app.services.document_extraction.extract_image_with_openai"
    ) as ocr, patch(
        "app.services.document_extraction.extract_scanned_pdf_with_openai"
    ) as vision:
        yield ocr
        ocr.assert_not_called()
        vision.assert_not_called()


# ---- Audit regressions Q2-02 / Q2-03 ----


@pytest.mark.parametrize(
    ("fixture_name", "outer_marker", "forwarded_name"),
    [
        (E02, "MK_E2_OUTER", E02_GENERATED_NAME),  # Q2-02: no file name
        (E02B, "MK_E2B_OUTER", "weitergeleitet.eml"),  # Q2-03: given file name
    ],
)
def test_q2_02_q2_03_forwarded_message_is_its_own_email(
    openai_calls, fixture_name, outer_marker, forwarded_name
):
    prepared, warnings = prepare_document_chunks(
        file_name=fixture_name, content=_fixture(fixture_name)
    )

    assert warnings == []
    for marker in MANIFEST[fixture_name]["markers"]:
        assert marker in _text(prepared)

    outer = _text(_outer_chunks(prepared))
    assert outer_marker in outer
    assert "MK_E2_INNER_BODY" not in outer
    assert outer.endswith(f"Anhänge: {forwarded_name}")
    assert "inner_anlage.pdf" not in outer
    assert _outer_chunks(prepared)[0]["metadata"]["attachment_count"] == 1

    forwarded = [
        item for item in _chunks_of(prepared, forwarded_name) if item["source_type"] == "eml"
    ]
    assert forwarded
    forwarded_text = _text(forwarded)
    assert f"Von: {INNER_FROM}" in forwarded_text
    assert f"Betreff: {INNER_SUBJECT}" in forwarded_text
    assert "Datum: Tue, 24 Nov 2026 10:00:00 +0100" in forwarded_text
    assert "MK_E2_INNER_BODY" in forwarded_text
    assert forwarded_text.endswith("Anhänge: inner_anlage.pdf")
    assert all(item["metadata"]["attachment_depth"] == 1 for item in forwarded)
    assert all(item["metadata"]["parent_filename"] == fixture_name for item in forwarded)
    assert all(item["metadata"]["sender"] == INNER_FROM for item in forwarded)


# ---- Audit regression Q2-14 ----


@pytest.mark.parametrize(
    ("fixture_name", "forwarded_name"),
    [(E02, E02_GENERATED_NAME), (E02B, "weitergeleitet.eml")],
)
def test_q2_14_attachment_of_forwarded_message_has_correct_provenance(
    openai_calls, fixture_name, forwarded_name
):
    prepared, _ = prepare_document_chunks(file_name=fixture_name, content=_fixture(fixture_name))

    chunks = _chunks_of(prepared, "inner_anlage.pdf")
    assert chunks and chunks[0]["source_type"] == "pdf"
    assert "MK_E2_INNER_PDF" in _text(chunks)
    for item in chunks:
        metadata = item["metadata"]
        assert metadata["attachment_depth"] == 2
        assert metadata["parent_filename"] == forwarded_name
        assert metadata["root_filename"] == fixture_name
        assert metadata["root_email_filename"] == fixture_name
        assert metadata["sender"] == INNER_FROM
        assert metadata["subject"] == INNER_SUBJECT


# ---- Guard: an attached .eml file (e13) and a forwarded message behave alike ----


def _provenance(prepared, fixture_name: str, forwarded_name: str) -> set[tuple]:
    def label(name):
        return {fixture_name: "<outer>", forwarded_name: "<forwarded>"}.get(name, name)

    return {
        (
            label(item["metadata"]["attachment_filename"]),
            item["metadata"]["attachment_depth"],
            label(item["metadata"]["parent_filename"]),
            item["source_type"],
            item["metadata"]["sender"],
        )
        for item in prepared
        if item["metadata"]["is_attachment"]
    }


def test_forwarded_message_and_attached_eml_file_have_same_provenance(openai_calls):
    forwarded, forwarded_warnings = prepare_document_chunks(file_name=E02B, content=_fixture(E02B))
    attached, attached_warnings = prepare_document_chunks(file_name=E13, content=_fixture(E13))

    assert forwarded_warnings == attached_warnings == []
    expected = {
        ("<forwarded>", 1, "<outer>", "eml", INNER_FROM),
        ("inner_anlage.pdf", 2, "<forwarded>", "pdf", INNER_FROM),
    }
    assert _provenance(forwarded, E02B, "weitergeleitet.eml") == expected
    assert _provenance(attached, E13, "original.eml") == expected


# ---- Forward inside a forward ----

FWD1_NAME = "MK_FWD1_SUBJECT Weiterleitung.eml"
FWD2_NAME = "MK_FWD2_SUBJECT Gutachten.eml"
FWD2_FROM = "MK_FWD2_FROM <gutachter@example.test>"


def _double_forward() -> bytes:
    fwd2 = _mail(FWD2_FROM, "MK_FWD2_SUBJECT Gutachten", "MK_FWD2_BODY Anbei das Gutachten.")
    fwd2.add_attachment(_inner_pdf(), maintype="application", subtype="pdf", filename="gutachten.pdf")
    fwd1 = _mail(
        "MK_FWD1_FROM <kollege@example.test>", "MK_FWD1_SUBJECT Weiterleitung", "MK_FWD1_BODY zur Info"
    )
    fwd1.add_attachment(fwd2)
    return _outer_with(fwd1)


def test_forward_inside_forward_keeps_each_level_separate(openai_calls):
    prepared, warnings = prepare_document_chunks(file_name="doppelt.eml", content=_double_forward())

    assert warnings == []
    levels = {
        "doppelt.eml": (_outer_chunks(prepared), 0, None, "MK_OUTER_BODY", FWD1_NAME),
        FWD1_NAME: (_chunks_of(prepared, FWD1_NAME), 1, "doppelt.eml", "MK_FWD1_BODY", FWD2_NAME),
        FWD2_NAME: (_chunks_of(prepared, FWD2_NAME), 2, FWD1_NAME, "MK_FWD2_BODY", "gutachten.pdf"),
    }
    body_markers = {"MK_OUTER_BODY", "MK_FWD1_BODY", "MK_FWD2_BODY", "MK_E2_INNER_PDF"}
    for chunks, depth, parent, marker, child in levels.values():
        assert chunks and all(item["source_type"] == "eml" for item in chunks)
        text = _text(chunks)
        assert marker in text
        assert not (body_markers - {marker}) & set(text.split())
        assert text.endswith(f"Anhänge: {child}")
        assert all(item["metadata"]["attachment_depth"] == depth for item in chunks)
        assert all(item["metadata"].get("parent_filename") == parent for item in chunks)

    pdf = _chunks_of(prepared, "gutachten.pdf")
    assert pdf and "MK_E2_INNER_PDF" in _text(pdf)
    assert all(item["metadata"]["attachment_depth"] == 3 for item in pdf)
    assert all(item["metadata"]["parent_filename"] == FWD2_NAME for item in pdf)
    assert all(item["metadata"]["sender"] == FWD2_FROM for item in pdf)
    assert all(item["metadata"]["root_filename"] == "doppelt.eml" for item in pdf)


# ---- Existing limits apply to forwarded messages ----


def test_depth_limit_applies_to_forward_inside_forward(openai_calls, monkeypatch):
    monkeypatch.setattr(document_indexing, "MAX_ATTACHMENT_DEPTH", 2)

    prepared, warnings = prepare_document_chunks(file_name="doppelt.eml", content=_double_forward())

    assert warnings == [f"Anhänge in {FWD2_NAME} wurden ab Tiefe 2 nicht weiter verarbeitet."]
    assert "MK_FWD2_BODY" in _text(_chunks_of(prepared, FWD2_NAME))
    assert _chunks_of(prepared, "gutachten.pdf") == []


def test_count_budget_counts_forwarded_message_and_its_attachments(openai_calls, monkeypatch):
    monkeypatch.setattr(document_indexing, "MAX_ATTACHMENT_COUNT", 1)

    prepared, warnings = prepare_document_chunks(file_name=E02, content=_fixture(E02))

    assert warnings == [
        "Anhang inner_anlage.pdf: Gesamtlimit für Anzahl oder Datenmenge erreicht."
    ]
    assert "MK_E2_INNER_BODY" in _text(_chunks_of(prepared, E02_GENERATED_NAME))
    assert _chunks_of(prepared, "inner_anlage.pdf") == []


def test_size_limit_applies_to_forwarded_message(openai_calls, monkeypatch):
    monkeypatch.setattr(document_indexing, "MAX_ATTACHMENT_BYTES", 100)

    prepared, warnings = prepare_document_chunks(file_name=E02, content=_fixture(E02))

    assert len(warnings) == 1
    assert warnings[0].startswith(f"Anhang {E02_GENERATED_NAME}: ")
    assert "überschreitet das konfigurierte Limit" in warnings[0]
    assert "MK_E2_INNER_BODY" not in _text(prepared)
    assert [item["metadata"]["is_attachment"] for item in prepared] == [False]


# ---- File name of a forwarded message ----


def test_given_name_without_extension_is_kept_and_extracted_as_email(openai_calls):
    inner = _mail("original@example.test", "Originalnachricht", "MK_NOEXT_BODY Text")

    prepared, warnings = prepare_document_chunks(
        file_name="ohne_endung.eml", content=_outer_with(inner, filename="Originalnachricht")
    )

    assert warnings == []
    chunks = _chunks_of(prepared, "Originalnachricht")
    assert chunks and chunks[0]["source_type"] == "eml"
    assert "MK_NOEXT_BODY" in _text(chunks)


def test_generated_name_is_sanitised_and_length_limited(openai_calls):
    subject = 'WG: Akte 12/2026 "Müller"? ' + "x" * 100
    inner = _mail("original@example.test", subject, "MK_LONG_BODY Text")

    prepared, warnings = prepare_document_chunks(
        file_name="lang.eml", content=_outer_with(inner)
    )

    expected = ("WG Akte 12 2026 Müller " + "x" * 100)[:80] + ".eml"
    assert warnings == []
    assert _text(_outer_chunks(prepared)).endswith(f"Anhänge: {expected}")
    assert "MK_LONG_BODY" in _text(_chunks_of(prepared, expected))


def test_forwarded_message_without_subject_gets_german_fallback_name(openai_calls):
    inner = _mail("original@example.test", None, "MK_NOSUBJECT_BODY Text")

    prepared, warnings = prepare_document_chunks(
        file_name="ohne_betreff.eml", content=_outer_with(inner)
    )

    assert warnings == []
    assert _text(_outer_chunks(prepared)).endswith("Anhänge: Weitergeleitete_Nachricht_1.eml")
    assert "MK_NOSUBJECT_BODY" in _text(_chunks_of(prepared, "Weitergeleitete_Nachricht_1.eml"))


# ---- Body rules (2.1) apply per message ----


def test_html_of_forwarded_message_is_not_compared_with_outer_plain_text(openai_calls):
    inner = EmailMessage()
    inner["From"] = "original@example.test"
    inner["Subject"] = "Nur HTML"
    inner.set_content("<html><body><p>MK_INNER_HTML_ONLY Text</p></body></html>", subtype="html")

    prepared, warnings = prepare_document_chunks(
        file_name="html_innen.eml", content=_outer_with(inner)
    )

    assert warnings == []
    outer = _text(_outer_chunks(prepared))
    assert HTML_SUPPLEMENT_HEADING not in outer
    assert "MK_INNER_HTML_ONLY" not in outer
    forwarded = _text(_chunks_of(prepared, "Nur HTML.eml"))
    assert "MK_INNER_HTML_ONLY" in forwarded
    assert HTML_SUPPLEMENT_HEADING not in forwarded
