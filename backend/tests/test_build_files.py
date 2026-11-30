"""Build files of the worker image (audit 1.7 and dependency pinning).

The image must carry the tiktoken encoding cl100k_base, install with the
generated constraints file, and must not ship pytest.
"""

import re
from pathlib import Path

BACKEND = Path(__file__).resolve().parent.parent


def _pins(name: str) -> dict[str, str]:
    path = BACKEND / name
    assert path.exists(), f"{name} is missing"
    pins = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.split("#", 1)[0].strip()
        match = re.fullmatch(r"([A-Za-z0-9_.\-]+)(?:\[[^\]]*\])?==(\S+)", line)
        if match:
            pins[re.sub(r"[-_.]+", "-", match.group(1)).lower()] = match.group(2)
    return pins


def test_constraints_agree_with_every_requirement_pin():
    requirements = _pins("requirements.txt")
    constraints = _pins("constraints.txt")
    assert requirements
    mismatched = {
        name: (version, constraints.get(name))
        for name, version in requirements.items()
        if constraints.get(name) != version
    }
    assert mismatched == {}, "regenerate constraints.txt with tools/freeze_constraints.py"


def test_pytest_only_in_dev_requirements():
    assert "pytest" not in _pins("requirements.txt")
    assert "pytest" not in _pins("constraints.txt")
    dev_lines = (BACKEND / "requirements-dev.txt").read_text(encoding="utf-8").splitlines()
    assert "-r requirements.txt" in dev_lines
    assert "pytest" in _pins("requirements-dev.txt")


def test_dockerfile_bundles_tiktoken_encoding_and_uses_constraints():
    dockerfile = (BACKEND / "Dockerfile").read_text(encoding="utf-8")
    assert re.search(r"^ENV .*\bTIKTOKEN_CACHE_DIR=\S+", dockerfile, re.M)
    assert "-c constraints.txt" in dockerfile
    assert re.search(r"get_encoding\(['\"]cl100k_base['\"]\)", dockerfile)
