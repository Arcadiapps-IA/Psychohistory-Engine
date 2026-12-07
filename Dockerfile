# Cloud Run image for the Psychohistory Engine API.
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app

COPY pyproject.toml README.md LICENSE ./
COPY psychohistory ./psychohistory
COPY api ./api
RUN pip install --no-cache-dir . -r api/requirements.txt

# Cloud Run sets $PORT.
CMD exec uvicorn api.main:app --host 0.0.0.0 --port ${PORT:-8080}
