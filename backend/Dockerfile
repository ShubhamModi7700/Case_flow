FROM python:3.13.14-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 TIKTOKEN_CACHE_DIR=/opt/tiktoken
WORKDIR /app
COPY requirements.txt constraints.txt ./
# Load cl100k_base once at build time so the container never downloads it (audit 1.7).
RUN pip install --no-cache-dir -r requirements.txt -c constraints.txt \
 && python -c "import tiktoken; tiktoken.get_encoding('cl100k_base')"
COPY app ./app
COPY scripts ./scripts
CMD ["python", "-m", "scripts.document_worker", "--loop", "--poll-seconds", "10"]
