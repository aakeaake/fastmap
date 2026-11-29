FROM python:3.12-slim

WORKDIR /app

COPY pyproject.toml uv.lock ./
COPY src/ src/
COPY frontend/ frontend/

ENV FRONTEND_DIR=/app/frontend

# Install the dependency versions in uv.lock (the ones CI tests, hash-checked),
# not whatever is newest on the day of the build; then fastmap itself.
RUN pip install --no-cache-dir uv \
    && uv export --locked --no-dev --no-emit-project -q -o requirements.txt \
    && pip install --no-cache-dir --require-hashes -r requirements.txt \
    && pip install --no-cache-dir --no-deps . \
    && pip uninstall -y uv \
    && rm requirements.txt

EXPOSE 8000

CMD uvicorn fastmap.main:app --host 0.0.0.0 --port ${PORT:-8000}
