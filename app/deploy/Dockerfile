FROM python:3.10-slim-bookworm
WORKDIR /srv/kbase
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 && rm -rf /var/lib/apt/lists/*
COPY app/pyproject.toml /srv/kbase/app/pyproject.toml
# CPU inference is the default. Remote model URLs can be provided per role.
RUN pip install --no-cache-dir --no-deps 'torch>=2.0.1' --index-url https://download.pytorch.org/whl/cpu
COPY app/knowledge_workspace /srv/kbase/app/knowledge_workspace
RUN pip install --no-cache-dir /srv/kbase/app
ENV PYTHONPATH=/srv/kbase/app WORKSPACE_DATA_DIR=/data WORKSPACE_MODEL_CACHE=/models
EXPOSE 9380
CMD ["python","-m","uvicorn","knowledge_workspace.services.model_api:create_from_env","--factory","--host","0.0.0.0","--port","9380"]
