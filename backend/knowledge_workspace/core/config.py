"""Product filesystem defaults, independent of the feature package layout."""
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_DATA_DIR = PROJECT_ROOT / ".cache" / "python-knowledge-workspace"
DEFAULT_UI_DIR = PROJECT_ROOT / "web" / "dist-workspace"
