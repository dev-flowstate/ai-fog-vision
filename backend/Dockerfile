# CPU image. Multi-arch: builds on x86-64 and on ARM64 (Oracle Cloud Ampere A1).
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt .
RUN pip install -r requirements.txt

COPY app ./app
COPY models/*.onnx ./models/
COPY benchmark.py .

RUN useradd --create-home --uid 10001 fogvision && mkdir -p /app/storage && chown fogvision /app/storage
USER fogvision

ENV STORAGE_DIR=/app/storage APP_ENV=production
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/health')"
# --proxy-headers: client IPs come from the reverse proxy (Caddy) for rate limiting.
CMD ["uvicorn", "app.main:create_app", "--factory", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers", "--forwarded-allow-ips=*"]
