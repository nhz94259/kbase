FROM python:3.10-slim-bookworm
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 libgomp1 && rm -rf /var/lib/apt/lists/*
COPY backend/pyproject.toml /app/backend/pyproject.toml
# CPU inference is the default. Remote model URLs can be provided per role.
RUN pip install --no-cache-dir --no-deps 'torch>=2.0.1' --index-url https://download.pytorch.org/whl/cpu
COPY backend/knowledge_workspace /app/backend/knowledge_workspace
RUN pip install --no-cache-dir /app/backend
COPY web/dist-workspace /app/web/dist-workspace
ENV PYTHONPATH=/app/backend WORKSPACE_DATA_DIR=/data WORKSPACE_UI_DIR=/app/web/dist-workspace WORKSPACE_MODEL_CACHE=/models
EXPOSE 9380
CMD ["python","-m","uvicorn","knowledge_workspace.app:app","--host","0.0.0.0","--port","9380"]
