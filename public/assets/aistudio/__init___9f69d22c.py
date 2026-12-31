"""Provider registry. Keyless/REST providers: simple.py. Model-backed: llm.py."""
from ..core import PROVIDERS
from . import llm, simple

_ALL = {**vars(simple), **vars(llm)}
PROVIDER_BUILDERS = {p: _ALL["build_" + p.replace("-", "_")] for p in PROVIDERS}
PROVIDER_NORMALIZERS = {
    p: _ALL["normalize_responses_api" if p in ("xai", "openai") else "normalize_" + p.replace("-", "_")]
    for p in PROVIDERS
}
