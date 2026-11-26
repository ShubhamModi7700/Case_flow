"""Regression tests for audit findings 2.1 and 2.6 (audit tests Q2-01, Q2-11).

2.1: ``extract_eml`` used the HTML part only when no text/plain part existed,
so content that was only in the HTML alternative was lost (Q2-01).

2.6: a body part with an unknown or broken charset raised in
``get_content()`` and was dropped by ``except ... continue`` without a
warning (Q2-11).

Fix: the plain text stays the main body; HTML lines that do not occur in it
(whitespace-normalised, compared with the whole plain body so line wrapping
does not matter) are appended once under a German heading. Body parts with
an unknown charset are decoded as UTF-8 with replacement characters and a
German warning goes into ``extraction_warnings``, which ends up in the
document's warning list (``processing_error``).
"""

from email.message import EmailMessage
from pathlib import Path

from app.services.document_extraction import extract_eml
from app.services.document_indexing import prepare_document_chunks

FIXTURES = Path(__file__).parent / "fixtures" / "audit"
HTML_SUPPLEMENT_HEADING = "Zusätzlich nur in der HTML-Fassung:"
CHARSET_WARNING = (
    'Textteil der E-Mail mit unbekanntem oder fehlerhaftem Zeichensatz "x-unknown-legacy" '
    "wurde ersatzweise als UTF-8 gelesen; Sonderzeichen können fehlerhaft sein."
)


def _fixture(name: str) -> bytes:
    return (FIXTURES / name).read_bytes()


def _text(prepared) -> str:
    return "\n".join(item["content"] for item in prepared)


def test_q2_01_html_only_content_is_appended_once():
    prepared, warnings = prepare_document_chunks(
        file_name="q2_e01_plain_plus_html.eml", content=_fixture("q2_e01_plain_plus_html.eml")
    )

    text = _text(prepared)
    assert "MK_E1_HTML_ONLY Frist 15.12.2026, Betrag 48.000 EUR" in text
    # The HTML line "MK_E1_PLAIN Kurzfassung." is already in the plain text.
    assert text.count("MK_E1_PLAIN") == 1
    assert text.count(HTML_SUPPLEMENT_HEADING) == 1
    assert text.index("MK_E1_PLAIN") < text.index(HTML_SUPPLEMENT_HEADING) < text.index("MK_E1_HTML_ONLY")
    assert warnings == []


def test_q2_11_unknown_charset_part_is_kept_with_warning():
    prepared, warnings = prepare_document_chunks(
        file_name="q2_e11_unknown_charset.eml", content=_fixture("q2_e11_unknown_charset.eml")
    )

    text = _text(prepared)
    assert "MK_E11_OK gueltiger Teil" in text
    assert "MK_E11_BADCHARSET wichtiger Inhalt im zweiten Teil" in text
    assert warnings == [CHARSET_WARNING]


def test_q2_11_warning_is_prefixed_when_mail_is_an_attachment():
    outer = EmailMessage()
    outer["From"] = "kanzlei@example.test"
    outer["To"] = "empfaenger@example.test"
    outer["Subject"] = "Weiterleitung"
    outer.set_content("MK_OUTER Anbei die Originalmail.")
    outer.add_attachment(
        _fixture("q2_e11_unknown_charset.eml"),
        maintype="application",
        subtype="octet-stream",
        filename="q2_e11_unknown_charset.eml",
    )

    prepared, warnings = prepare_document_chunks(file_name="outer.eml", content=outer.as_bytes())

    assert "MK_E11_BADCHARSET" in _text(prepared)
    assert warnings == [f"Anhang q2_e11_unknown_charset.eml: {CHARSET_WARNING}"]


def test_unknown_charset_with_invalid_bytes_counts_replacement_characters():
    message = (
        b"From: a@example.test\r\nSubject: Kodierung\r\nMIME-Version: 1.0\r\n"
        b'Content-Type: text/plain; charset="x-unknown-legacy"\r\n\r\n'
        b"MK_BAD Gr\xfc\xdfe\r\n"
    )

    extracted = extract_eml(message)

    assert "MK_BAD Gr��e" in extracted.sections[0].text
    assert extracted.metadata["extraction_warnings"] == [
        f"{CHARSET_WARNING} 2 Zeichen wurden durch Ersatzzeichen (�) ersetzt."
    ]


def test_matching_plain_and_html_add_no_section_and_no_warning():
    # Same content, different wrapping: plain hard-wrapped at ~40 characters,
    # HTML as long paragraphs, a table row whose cells the plain text separates
    # with a tab, a quoted line, umlauts and &nbsp;.
    plain = (
        "Sehr geehrte Frau Müller,\n"
        "\n"
        "wir bestätigen den Verhandlungstermin am\n"
        "15.12.2026 um 10:00 Uhr im Landgericht\n"
        "Köln, Saal 112.\n"
        "\n"
        "Aktenzeichen\t12 O 345/26\n"
        "\n"
        "> Bitte bringen Sie die Originalvollmacht\n"
        "> mit.\n"
        "\n"
        "Mit freundlichen Grüßen\n"
        "Kanzlei Beispiel\n"
    )
    html = (
        "<html><head><style>p {margin:0}</style></head><body>"
        "<p>Sehr geehrte Frau&nbsp;Müller,</p>"
        "<p>wir bestätigen den Verhandlungstermin am 15.12.2026 um 10:00&nbsp;Uhr "
        "im Landgericht Köln, Saal 112.</p>"
        "<table><tr><td>Aktenzeichen</td><td>12 O 345/26</td></tr></table>"
        "<blockquote><p>Bitte bringen Sie die Originalvollmacht mit.</p></blockquote>"
        "<p>Mit freundlichen Grüßen<br>Kanzlei Beispiel</p>"
        "</body></html>"
    )
    message = EmailMessage()
    message["From"] = "kanzlei@example.test"
    message["Subject"] = "Termin"
    message.set_content(plain)
    message.add_alternative(html, subtype="html")

    extracted = extract_eml(message.as_bytes())
    prepared, warnings = prepare_document_chunks(file_name="termin.eml", content=message.as_bytes())

    assert HTML_SUPPLEMENT_HEADING not in extracted.sections[0].text
    assert "extraction_warnings" not in extracted.metadata
    assert warnings == []
    assert _text(prepared).count("Verhandlungstermin") == 1
