from __future__ import annotations

import base64
import logging
import time

from openai import (
    APIConnectionError,
    APIError,
    RateLimitError,
)
from pydantic import BaseModel, Field

from app.services.ai_provider import get_ai_provider
from app.prompts.extraction import SYSTEM_PROMPT

logger = logging.getLogger(__name__)


class VisionPdfPage(BaseModel):
    page_number: int = Field(ge=1)
    text: str


class VisionPdfExtraction(BaseModel):
    pages: list[VisionPdfPage]


# Size limit of one vision call. extract_pdf splits larger PDFs into
# batches below this limit (audit 1.9).
MAX_VISION_PDF_BYTES = 49 * 1024 * 1024
# Pages per vision call: keeps one structured answer small and limits the
# loss of a failed call to a few pages.
MAX_VISION_PAGES_PER_CALL = 10


def _page_instruction(page_count: int | None) -> str:
    if not page_count:
        return ""
    return f"""
Die Datei hat {page_count} Seiten. page_number ist die Position der Seite in
dieser Datei (1 bis {page_count}), nicht eine aufgedruckte Seitenzahl.
Gib jede Seite genau einmal zurück; eine leere Seite mit leerem Text.
"""


def extract_scanned_pdf_with_openai(
    pdf_bytes: bytes,
    *,
    file_name: str = "document.pdf",
    page_count: int | None = None,
) -> VisionPdfExtraction:
    """OCR a PDF via OpenAI vision and return the pages as answered.

    The answer is not filtered: empty pages and duplicate page numbers are
    returned as they come, so the caller can check them against the pages
    it sent (audit 1.2, 1.3). The caller also decides whether too little
    text was recognised.
    """

    if not pdf_bytes:
        raise ValueError("Die PDF-Datei ist leer.")

    if len(pdf_bytes) > MAX_VISION_PDF_BYTES:
        raise ValueError(
            "Das PDF überschreitet die maximale Größe von 49 MB."
        )

    encoded = base64.b64encode(pdf_bytes).decode()

    response = None

    for attempt in range(3):

        try:

            response = get_ai_provider().structured_parse(

                
                input=[
                    {
                        "role": "system",
                        "content": SYSTEM_PROMPT,
                    },
                    {
                        "role": "user",
                        "content": [
                            {
                                "type": "input_file",
                                "filename": file_name,
                                "file_data": f"data:application/pdf;base64,{encoded}",
                            },
                            {
                                "type": "input_text",
                                "text": """
Extrahiere den vollständigen lesbaren Text.

Für jede Seite:

- Seitennummer beibehalten
- Reihenfolge beibehalten
- Tabellen möglichst strukturiert übernehmen
- Nur lesbaren Text
- Keine Interpretation
- Keine Zusammenfassung
""" + _page_instruction(page_count),
                            },
                        ],
                    },
                ],

                text_format=VisionPdfExtraction,
                purpose="vision",
            )

            break

        except RateLimitError:

            if attempt == 2:
                raise RuntimeError(
                    "OpenAI-Ratenlimit erreicht."
                )

            time.sleep(2 ** attempt)

        except APIConnectionError as exc:

            raise RuntimeError(
                "Keine Verbindung zum OpenAI-Dienst."
            ) from exc

        except APIError as exc:

            raise RuntimeError(
                f"OpenAI API Fehler: {exc}"
            ) from exc

    if response is None:

        raise RuntimeError(
            "Keine Antwort von OpenAI erhalten."
        )

    if response.output_parsed is None:

        raise RuntimeError(
            "OpenAI konnte keinen PDF-Text extrahieren."
        )

    result = response.output_parsed

    # Stable sort: duplicate page numbers keep their answer order.
    result.pages = sorted(
        result.pages,
        key=lambda page: page.page_number,
    )

    total_text = "\n".join(
        page.text
        for page in result.pages
    )

    logger.info(
        "PDF Vision completed",
        extra={
            "file": file_name,
            "pages": len(result.pages),
            "characters": len(total_text),
            "model": get_ai_provider().analysis_model(),
        },
    )

    return result