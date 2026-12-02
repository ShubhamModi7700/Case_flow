"""Draft text rebuilt from stored chunks (Schriftsatz prüfen).

``chunking.split_text`` cuts overlapping windows. ``build_draft_text``
removes the overlap again: a DOCX comes back as its paragraphs ("Abs. n"),
without header and footer; a PDF as one passage per page ("S. n"). A missing
overlap is flagged, and drafts above 60,000 characters are refused.
"""

from types import SimpleNamespace

import pytest

from app.services import chunking
from app.services.draft_text import (
    MAX_DRAFT_CHARS,
    DraftEmptyError,
    DraftTooLongError,
    build_draft_text,
    merge_overlap,
)


def _paragraphs(count: int) -> list[str]:
    return [
        f"Absatz {n}: Die Beklagte hat am {n}. März die Lieferung der Ware verweigert, "
        f"obwohl der Kläger die vereinbarte Anzahlung über {n * 100} Euro geleistet hatte "
        f"und die Übergabe für den Folgetag schriftlich bestätigt worden war."
        for n in range(1, count + 1)
    ]


def _chunks(texts, *, start_index=0, start_id=1, page_number=None, docx_part="body"):
    metadata = {"docx_part": docx_part} if docx_part else {}
    return [
        SimpleNamespace(id=start_id + i, chunk_index=start_index + i, content=text, page_number=page_number,
                        sheet_name=None, email_section=None, metadata_json=metadata)
        for i, text in enumerate(texts)
    ]


@pytest.fixture(params=["tiktoken", "fallback"])
def split_mode(request, monkeypatch):
    if request.param == "fallback":
        monkeypatch.setattr(chunking, "_encoding", lambda: None)
    return request.param


def test_docx_body_comes_back_as_its_paragraphs(split_mode):
    paragraphs = _paragraphs(60)
    pieces = [chunk.content for chunk in chunking.split_text("\n\n".join(paragraphs))]
    assert len(pieces) > 2  # the text really is cut into overlapping chunks

    header = _chunks(["[Kopfzeile] Kanzlei Muster"], docx_part="header")
    body = _chunks(pieces, start_index=1, start_id=10)
    footer = _chunks(["[Fußzeile] Seite 1"], start_index=1 + len(pieces), start_id=99, docx_part="footer")

    draft = build_draft_text(header + body + footer, is_pdf=False)

    assert [p.text for p in draft.passages] == paragraphs
    assert [p.passage_id for p in draft.passages[:3]] == ["E1", "E2", "E3"]
    assert [p.paragraph for p in draft.passages] == list(range(1, 61))
    assert draft.passages[2].label == "Abs. 3"
    assert all(p.page_number is None for p in draft.passages)
    assert draft.overlap_uncertain is False


def test_pdf_gives_one_passage_per_page(split_mode):
    page_one = "\n".join(_paragraphs(25))
    page_two = "Seite zwei: Antrag auf Klageabweisung."
    pieces = [chunk.content for chunk in chunking.split_text(page_one)]
    assert len(pieces) > 1
    chunks = _chunks(pieces, page_number=1, docx_part=None) + _chunks(
        [page_two], start_index=len(pieces), start_id=50, page_number=2, docx_part=None)

    draft = build_draft_text(chunks, is_pdf=True)

    assert [(p.passage_id, p.page_number, p.paragraph) for p in draft.passages] == [("E1", 1, None), ("E2", 2, None)]
    assert draft.passages[0].text == page_one
    assert draft.passages[1].label == "S. 2"
    assert draft.overlap_uncertain is False


def test_missing_overlap_is_flagged_and_text_kept():
    chunks = _chunks(["Erster Absatz ohne Überlappung.", "Zweiter Absatz, ganz anderer Text."])

    draft = build_draft_text(chunks, is_pdf=False)

    assert draft.overlap_uncertain is True
    assert [p.text for p in draft.passages] == ["Erster Absatz ohne Überlappung.", "Zweiter Absatz, ganz anderer Text."]


def test_short_accidental_match_is_not_taken_as_overlap():
    joined, matched = merge_overlap("Der Vertrag endet am 1.", "1. Januar beginnt die Frist.")
    assert matched is False
    assert joined == "Der Vertrag endet am 1.\n1. Januar beginnt die Frist."


def test_draft_above_the_limit_is_refused():
    assert MAX_DRAFT_CHARS == 60_000
    build_draft_text(_chunks(["a" * MAX_DRAFT_CHARS]), is_pdf=False)
    with pytest.raises(DraftTooLongError, match="Der Entwurf ist zu lang für die Prüfung."):
        build_draft_text(_chunks(["a" * (MAX_DRAFT_CHARS + 1)]), is_pdf=False)


def test_draft_with_header_only_has_no_reviewable_text():
    with pytest.raises(DraftEmptyError):
        build_draft_text(_chunks(["[Kopfzeile] Kanzlei"], docx_part="header"), is_pdf=False)
