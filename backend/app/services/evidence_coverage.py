"""Bounded prompt evidence and request-time coverage (not legal review completeness)."""


def is_partial(doc):
    """Indexed with warnings: readable content is embedded, some content was lost."""
    return doc.processing_status == 'Partial' and doc.embedding_status == 'Ready'


def mark_incomplete_sources(sources, documents):
    """Mark sources from a Partial document so they are never shown as complete."""
    warnings = {doc.id: doc.processing_error for doc in documents if doc.processing_status == 'Partial'}
    for source in sources:
        if source['document_id'] in warnings:
            source['document_incomplete'] = True
            source['document_warning'] = warnings[source['document_id']]
    return sources


def select_prompt_chunks(chunks, task_type):
    unique = {}
    for row in chunks:
        unique.setdefault(row['chunk_id'], row)
    first, rest, seen = [], [], set()
    for row in unique.values():
        doc = row['document_id']
        (rest if doc in seen else first).append(row)
        seen.add(doc)
    cap = 18 if task_type == 'question' else 40
    return [{**row, 'content': row['content'][:2400]} for row in (first + rest)[:cap] if row.get('content', '').strip()]


def summarize_coverage(documents, chunks):
    supplied = {row['document_id'] for row in chunks}
    ids = {doc.id for doc in documents}
    ready = {doc.id for doc in documents if doc.processing_status == 'Ready' and doc.embedding_status == 'Ready'}
    failed = {doc.id for doc in documents if 'Failed' in (doc.processing_status, doc.embedding_status)}
    partial = [doc for doc in documents if is_partial(doc)]
    return dict(total_documents=len(ids), ready_documents=len(ready), failed_documents=len(failed),
                partial_documents=len(partial),
                other_documents=len(ids-ready-failed-{doc.id for doc in partial}), supplied_documents=len(ids & supplied),
                supplied_chunks=len(chunks), omitted_documents=[dict(document_id=doc.id, filename=doc.file_name) for doc in documents if doc.id not in supplied],
                incomplete_documents=[dict(document_id=doc.id, filename=doc.file_name, processing_error=doc.processing_error,
                                           supplied=doc.id in supplied) for doc in partial])
