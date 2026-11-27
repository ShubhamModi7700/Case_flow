"""Regression tests for audit findings 1.4 and 1.5 (audit tests Q1-05, Q1-06).

1.4: extract_docx read only body paragraphs and appended the tables at the
end. Header, footer, nested table, content control (w:sdt), tracked
insertion (w:ins), text box and comment were missing (Q1-05).
Fix: the XML is walked in document order; headers, footers, comments,
footnotes and endnotes are read as well. Tracked deletions are left out and
recorded as metadata and as a processing note (not a warning).

1.5: extract_xlsx used data_only=True only, so a formula without stored
value was empty; comments were not read; str(value) dropped number and date
formats (Q1-06).
Fix: a formula without stored value is shown as labelled formula text,
comments are read, and the cell's number format is applied with German
separators. "General" stays as before.

Neither change makes a document Partial: no extraction warnings are added.
"""

import json
import zipfile
from datetime import datetime, time
from email.message import EmailMessage
from io import BytesIO
from pathlib import Path

import pytest
from openpyxl import Workbook

from app.services.document_extraction import extract_docx, extract_xlsx
from app.services.document_indexing import prepare_document_chunks

FIXTURES = Path(__file__).parent / "fixtures" / "audit"
DOCX = "q1_docx_features.docx"
XLSX = "q1_xlsx_features.xlsx"
MANIFEST = json.loads((FIXTURES / "manifest.json").read_text(encoding="utf-8"))
DOCUMENT_XML = "word/document.xml"
INS_PARAGRAPH = (
    '<w:p><w:ins w:id="1" w:author="Audit" w:date="2026-11-24T00:00:00Z"><w:r>'
    "<w:t>MK_DOCX_INS nachverfolgte Einfuegung</w:t></w:r></w:ins></w:p>"
)
FORMULA_CELL = '<c r="A3"><f>"MK_XLSX_"&amp;"FORMEL"</f><v></v></c>'


def _fixture(name: str) -> bytes:
    return (FIXTURES / name).read_bytes()


def _rewrite_zip(source: bytes, changes: dict) -> bytes:
    """Copy an OOXML package; a change is a function of the part text or new part text."""
    pending = dict(changes)
    output = BytesIO()
    with zipfile.ZipFile(BytesIO(source)) as original, zipfile.ZipFile(
        output, "w", zipfile.ZIP_DEFLATED
    ) as copy:
        for item in original.infolist():
            data = original.read(item.filename)
            change = pending.pop(item.filename, None)
            if callable(change):
                data = change(data.decode("utf-8")).encode("utf-8")
            copy.writestr(item, data)
        for name, text in pending.items():
            copy.writestr(name, text.encode("utf-8"))
    return output.getvalue()


def _docx_body_insert(xml: str) -> bytes:
    """The Q1-05 fixture with ``xml`` inserted after the tracked insertion paragraph."""
    return _rewrite_zip(
        _fixture(DOCX),
        {DOCUMENT_XML: lambda text: text.replace(INS_PARAGRAPH, INS_PARAGRAPH + xml, 1)},
    )


def _all_text(document) -> str:
    return "\n\n".join(section.text for section in document.sections)


def _body(document) -> str:
    (body,) = [s.text for s in document.sections if s.metadata.get("docx_part") == "body"]
    return body


def _deletion(index: int, text: str) -> str:
    return (
        f'<w:del w:id="{100 + index}" w:author="Audit" w:date="2026-11-24T00:00:00Z">'
        f"<w:r><w:delText>{text}</w:delText></w:r></w:del>"
    )


# ---- Q1-05 / 1.4: DOCX ----


def test_q1_05_docx_every_marker_extracted_and_table_in_place():
    document = extract_docx(_fixture(DOCX))
    text = _all_text(document)

    missing = [marker for marker in MANIFEST[DOCX]["markers"] if marker not in text]
    assert missing == []

    body = _body(document)
    order = [
        "MK_DOCX_BEFORE", "MK_DOCX_TABLE", "MK_DOCX_NESTED", "MK_DOCX_AFTER",
        "MK_DOCX_SDT", "MK_DOCX_INS", "MK_DOCX_TEXTBOX", "Absatz mit Kommentar",
        "MK_DOCX_COMMENT",
    ]
    positions = [body.index(marker) for marker in order]
    assert positions == sorted(positions), dict(zip(order, positions))

    # The table stays in place; the nested table is inside its cell.
    assert (
        "MK_DOCX_BEFORE Absatz vor der Tabelle\n\n"
        "MK_DOCX_TABLE Position | Betrag\n"
        "[verschachtelte Tabelle: MK_DOCX_NESTED verschachtelte Tabelle] | \n\n"
        "MK_DOCX_AFTER Absatz nach der Tabelle"
    ) in body
    assert "\n\n[Textfeld] MK_DOCX_TEXTBOX Textfeld\n\n" in body
    assert body.endswith(
        "Absatz mit Kommentar\n\n[Kommentar von Audit] MK_DOCX_COMMENT Kommentar"
    )

    assert [(s.metadata["docx_part"], s.text) for s in document.sections] == [
        ("header", "[Kopfzeile] MK_DOCX_HEADER Kopfzeile Aktenzeichen"),
        ("body", body),
        ("footer", "[Fußzeile] MK_DOCX_FOOTER Fusszeile Seite"),
    ]
    assert document.metadata == {"tracked_deletion_count": 0}


def test_q1_05_docx_is_not_partial():
    _prepared, warnings = prepare_document_chunks(file_name="vertrag.docx", content=_fixture(DOCX))
    assert warnings == []


@pytest.mark.parametrize(
    ("count", "note"),
    [
        (1, "Dokument enthält 1 nachverfolgte Löschung; der gelöschte Text wurde nicht übernommen."),
        (2, "Dokument enthält 2 nachverfolgte Löschungen; der gelöschte Text wurde nicht übernommen."),
    ],
)
def test_docx_tracked_deletions_left_out_and_recorded_as_note(count, note):
    paragraphs = [
        '<w:p><w:r><w:t xml:space="preserve">Betrag: </w:t></w:r>'
        + _deletion(1, "MK_DEL_ALT 1.000 EUR")
        + '<w:ins w:id="200" w:author="Audit" w:date="2026-11-24T00:00:00Z">'
        "<w:r><w:t>MK_INS_NEU 2.000 EUR</w:t></w:r></w:ins></w:p>",
        "<w:p><w:r><w:t>Zweiter Absatz</w:t></w:r>" + _deletion(2, "MK_DEL_ZWEI") + "</w:p>",
    ]
    content = _docx_body_insert("".join(paragraphs[:count]))

    document = extract_docx(content)
    text = _all_text(document)
    assert "Betrag: MK_INS_NEU 2.000 EUR" in text
    assert "MK_DEL_" not in text
    assert document.metadata["tracked_deletion_count"] == count
    assert document.metadata["extraction_notes"] == [note]

    # A note, not a warning: the document does not become Partial.
    prepared, warnings = prepare_document_chunks(file_name="vertrag.docx", content=content)
    assert warnings == []
    assert prepared and all(item["metadata"]["processing_notes"] == [note] for item in prepared)


def test_docx_attachment_tracked_deletion_note_names_the_attachment():
    message = EmailMessage()
    message["From"] = "absender@example.org"
    message["To"] = "kanzlei@example.org"
    message["Subject"] = "Vertragsentwurf"
    message.set_content("MK_MAIL_BODY Anbei der Entwurf.")
    message.add_attachment(
        _docx_body_insert(
            "<w:p><w:r><w:t>Absatz</w:t></w:r>" + _deletion(1, "MK_DEL_ALT") + "</w:p>"
        ),
        maintype="application",
        subtype="vnd.openxmlformats-officedocument.wordprocessingml.document",
        filename="Entwurf.docx",
    )

    prepared, warnings = prepare_document_chunks(file_name="mail.eml", content=message.as_bytes())

    assert warnings == []
    attachment_chunks = [item for item in prepared if item["metadata"]["is_attachment"]]
    assert attachment_chunks
    assert all(
        item["metadata"]["processing_notes"] == [
            "Anhang Entwurf.docx: Dokument enthält 1 nachverfolgte Löschung; "
            "der gelöschte Text wurde nicht übernommen."
        ]
        for item in attachment_chunks
    )
    assert "MK_DEL_ALT" not in "\n".join(item["content"] for item in prepared)


def test_docx_footnotes_and_endnotes_follow_their_paragraph():
    w = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'

    def notes_part(kind: str, text: str) -> str:
        return (
            f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:{kind}s {w}>'
            f'<w:{kind} w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:{kind}>'
            f'<w:{kind} w:type="continuationSeparator" w:id="0"><w:p><w:r><w:t>MK_SEPARATOR</w:t></w:r></w:p></w:{kind}>'
            f'<w:{kind} w:id="1"><w:p><w:r><w:{kind}Ref/></w:r><w:r><w:t>{text}</w:t></w:r></w:p></w:{kind}>'
            f"</w:{kind}s>"
        )

    def add_relationships(text: str) -> str:
        return text.replace(
            "</Relationships>",
            '<Relationship Id="rIdFn" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/>'
            '<Relationship Id="rIdEn" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/endnotes" Target="endnotes.xml"/>'
            "</Relationships>",
        )

    def add_content_types(text: str) -> str:
        return text.replace(
            "</Types>",
            '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>'
            '<Override PartName="/word/endnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.endnotes+xml"/>'
            "</Types>",
        )

    paragraph = (
        "<w:p><w:r><w:t>Text mit Fußnote</w:t></w:r>"
        '<w:r><w:footnoteReference w:id="1"/></w:r>'
        "<w:r><w:t xml:space=\"preserve\"> und Endnote</w:t></w:r>"
        '<w:r><w:endnoteReference w:id="1"/></w:r></w:p>'
    )
    content = _rewrite_zip(
        _fixture(DOCX),
        {
            DOCUMENT_XML: lambda text: text.replace(INS_PARAGRAPH, INS_PARAGRAPH + paragraph, 1),
            "word/_rels/document.xml.rels": add_relationships,
            "[Content_Types].xml": add_content_types,
            "word/footnotes.xml": notes_part("footnote", "MK_FN_TEXT Fundstelle"),
            "word/endnotes.xml": notes_part("endnote", "MK_EN_TEXT Anmerkung"),
        },
    )

    body = _body(extract_docx(content))

    assert (
        "Text mit Fußnote[Fn. 1] und Endnote[En. 1]\n\n"
        "[Fußnote 1] MK_FN_TEXT Fundstelle\n\n"
        "[Endnote 1] MK_EN_TEXT Anmerkung"
    ) in body
    assert "MK_SEPARATOR" not in body


def test_docx_placeholder_left_out_and_alternate_text_box_read_once():
    xml = (
        # Content control that only shows Word's placeholder text.
        '<w:sdt><w:sdtPr><w:showingPlcHdr/></w:sdtPr><w:sdtContent><w:p><w:r>'
        "<w:t>MK_PLACEHOLDER Klicken Sie hier, um Text einzugeben.</w:t></w:r></w:p></w:sdtContent></w:sdt>"
        # Inline content control inside a paragraph.
        '<w:p><w:r><w:t xml:space="preserve">Mandant: </w:t></w:r><w:sdt><w:sdtContent><w:r>'
        "<w:t>MK_INLINE_SDT Muster GmbH</w:t></w:r></w:sdtContent></w:sdt></w:p>"
        # Text box stored as DrawingML (Choice) and as VML (Fallback).
        '<w:p><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wps:txbx><w:txbxContent>'
        "<w:p><w:r><w:t>MK_ALT_BOX</w:t></w:r></w:p></w:txbxContent></wps:txbx></w:drawing></mc:Choice>"
        "<mc:Fallback><w:pict><v:textbox><w:txbxContent><w:p><w:r><w:t>MK_ALT_BOX</w:t></w:r></w:p>"
        "</w:txbxContent></v:textbox></w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p>"
        # Field code: only the displayed result is text.
        '<w:p><w:r><w:t xml:space="preserve">Seite </w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r>'
        '<w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>'
        '<w:r><w:t>7</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>'
    )

    body = _body(extract_docx(_docx_body_insert(xml)))

    assert "MK_PLACEHOLDER" not in body
    assert "\n\nMandant: MK_INLINE_SDT Muster GmbH\n\n" in body
    assert body.count("MK_ALT_BOX") == 1
    assert "[Textfeld] MK_ALT_BOX" in body
    assert "\n\nSeite 7\n\n" in body
    assert "PAGE" not in body


# ---- Q1-06 / 1.5: XLSX ----


def test_q1_06_xlsx_formula_comment_and_formats_kept():
    document = extract_xlsx(_fixture(XLSX))
    sheets = {section.sheet_name: section for section in document.sections}

    assert sheets["Daten"].text.splitlines() == [
        "Position | Betrag | Faellig",
        "MK_XLSX_S1 Rechnung 1 | 1.234,50 EUR | 15.03.2026",
        '[Formel ohne gespeicherten Wert: ="MK_XLSX_"&"FORMEL"] |  | ',
        "Zelle mit Kommentar [Kommentar: MK_XLSX_COMMENT Notiz] |  | ",
    ]
    assert sheets["Daten"].metadata == {"formula_cells_without_value": 1}
    assert sheets["Intern"].text == "MK_XLSX_HIDDEN verstecktes Blatt"

    text = _all_text(document)
    # Every manifest marker except the formula result, which only a formula
    # engine could compute: the formula is never shown as a result.
    expected = [marker for marker in MANIFEST[XLSX]["markers"] if marker != "MK_XLSX_FORMEL"]
    assert [marker for marker in expected if marker not in text] == []
    assert "MK_XLSX_FORMEL" not in text
    assert "extraction_warnings" not in document.metadata


def test_q1_06_xlsx_is_not_partial():
    _prepared, warnings = prepare_document_chunks(file_name="tabelle.xlsx", content=_fixture(XLSX))
    assert warnings == []


def test_xlsx_formula_with_stored_value_shows_the_value():
    content = _rewrite_zip(
        _fixture(XLSX),
        {
            "xl/worksheets/sheet1.xml": lambda text: text.replace(
                FORMULA_CELL,
                '<c r="A3" t="str"><f>"MK_XLSX_"&amp;"FORMEL"</f><v>MK_XLSX_FORMEL</v></c>',
            )
        },
    )

    daten = extract_xlsx(content).sections[0]

    assert daten.text.splitlines()[2] == "MK_XLSX_FORMEL |  | "
    assert daten.metadata == {}


def test_xlsx_comment_outside_the_used_range_is_kept():
    content = _rewrite_zip(
        _fixture(XLSX),
        {"xl/comments/comment1.xml": lambda text: text.replace('ref="A4"', 'ref="E9"')},
    )

    lines = extract_xlsx(content).sections[0].text.splitlines()

    assert lines[3] == "Zelle mit Kommentar |  | "
    assert lines[-1] == "[Kommentar zu E9: MK_XLSX_COMMENT Notiz]"


@pytest.mark.parametrize(
    ("value", "number_format", "expected"),
    [
        (1234.5, "General", "1234.5"),
        (1234.5, '#,##0.00 "EUR"', "1.234,50 EUR"),
        (1234.5, "[$€-407] #,##0.00", "€ 1.234,50"),
        (1234567.891, "#,##0", "1.234.568"),
        (0.125, "0.0%", "12,5%"),
        (2.675, "0.00", "2,68"),
        (-3, "0", "-3"),
        (-1234.5, "#,##0.00;[Red]-#,##0.00", "-1.234,50"),
        (-5, "#,##0.00_);(#,##0.00)", "(5,00)"),
        (5, "#,##0.00_);(#,##0.00)", "5,00"),
        (1234, "00000", "01234"),
        (0.5, "# ?/?", "0.5"),
        (12345.678, "0.00E+00", "12345.678"),
        (datetime(2026, 3, 15), "mm-dd-yy", "15.03.2026"),
        (datetime(2026, 3, 15, 9, 5), "m/d/yy h:mm", "15.03.2026 09:05"),
        (datetime(2026, 3, 15, 14, 5, 7), "hh:mm:ss", "14:05:07"),
        (datetime(2026, 3, 15), "d. mmmm yyyy", "15. März 2026"),
        (datetime(2026, 3, 15), "dddd, dd.mm.yy", "Sonntag, 15.03.26"),
        (time(14, 5), "h:mm AM/PM", "2:05 PM"),
        (True, "General", "True"),
        ("Text", "0.00", "Text"),
    ],
)
def test_xlsx_number_formats(value, number_format, expected):
    workbook = Workbook()
    workbook.active["A1"] = value
    workbook.active["A1"].number_format = number_format
    buffer = BytesIO()
    workbook.save(buffer)

    assert extract_xlsx(buffer.getvalue()).sections[0].text == expected
