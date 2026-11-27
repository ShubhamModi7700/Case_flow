import logging
from dataclasses import dataclass

import tiktoken

logger = logging.getLogger(__name__)


@dataclass
class Chunk:
    content: str
    token_count: int


def _encoding():
    """The cl100k_base encoding, or None; every fallback is logged (audit 1.7)."""
    try:
        return tiktoken.get_encoding("cl100k_base")
    except Exception as exc:
        logger.warning(
            "tiktoken encoding cl100k_base could not be loaded (%s: %s); chunking "
            "falls back to character-based token estimates and count_tokens to the "
            "UTF-8 byte length",
            type(exc).__name__,
            exc,
        )
        return None


def count_tokens(text: str) -> int:
    """Tokens of ``text`` with the chunking encoding (cl100k_base).

    Without tiktoken the UTF-8 byte length is returned: a byte-level BPE
    never yields more tokens than bytes, so this is a safe upper bound for
    request budgets (audit 5.6), unlike the chunking estimate of len // 4.
    """
    encoding = _encoding()
    if encoding is None:
        return len(text.encode("utf-8"))
    return len(encoding.encode(text, disallowed_special=()))


def split_text(
    text: str,
    *,
    max_tokens: int = 700,
    overlap_tokens: int = 100,
) -> list[Chunk]:
    normalized = "\n".join(line.strip() for line in text.splitlines() if line.strip())
    if not normalized:
        return []

    encoding = _encoding()
    if encoding is None:
        size = 3000
        overlap = 400
        return [
            Chunk(normalized[start:start + size], len(normalized[start:start + size]) // 4)
            for start in range(0, len(normalized), max(1, size - overlap))
            if normalized[start:start + size].strip()
        ]

    tokens = encoding.encode(normalized)
    step = max(1, max_tokens - overlap_tokens)
    chunks: list[Chunk] = []
    for start in range(0, len(tokens), step):
        token_slice = tokens[start:start + max_tokens]
        if not token_slice:
            break
        content = encoding.decode(token_slice).strip()
        if content:
            chunks.append(Chunk(content=content, token_count=len(token_slice)))
        if start + max_tokens >= len(tokens):
            break
    return chunks
