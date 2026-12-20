FROM python:3.10-slim-bookworm
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 && rm -rf /var/lib/apt/lists/*
COPY backend/pyproject.toml /app/backend/pyproject.toml
# CPU inference is the default. Remote model URLs can be provided per role.
RUN pip install --no-cache-dir --no-deps 'torch>=2.0.1' --index-url https://download.pytorch.org/whl/cpu
COPY backend/knowledge_workspace /app/backend/knowledge_workspace
RUN pip install --no-cache-dir /app/backend
ENV PYTHONPATH=/app/backend WORKSPACE_DATA_DIR=/data WORKSPACE_MODEL_CACHE=/models
EXPOSE 9380
CMD ["python","-m","uvicorn","knowledge_workspace.services.model_api:create_from_env","--factory","--host","0.0.0.0","--port","9380"]
