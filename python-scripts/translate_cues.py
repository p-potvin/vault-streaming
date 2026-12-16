"""Translate subtitle cue texts (vault-streaming: AI subtitles from the Moments transcript).

stdin:  {"source": "en" | "und", "target": "fr", "texts": ["...", ...]}
stdout: {"texts": ["...", ...]}  (same length and order; a line that fails stays in its source language)

Uses vw_media.translate.Translator: Hugging Face Inference Providers (VW_HF_TRANSLATE_MODEL, default
openai/gpt-oss-120b:cheapest here; the token from HF_TOKEN or the huggingface-cli login), Google as fallback.
"""

import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
# the model vw better-subtitles uses (vault-commander Start-BetterSubtitles.ps1); the translator's own default
# (command-a-translate) is served by no provider enabled on this account
os.environ.setdefault("VW_HF_TRANSLATE_MODEL", "openai/gpt-oss-120b:cheapest")

from vw_media.translate import Translator  # noqa: E402


def main() -> int:
    req = json.loads(sys.stdin.buffer.read().decode("utf-8") or "{}")
    out_stream = sys.stdout.buffer
    sys.stdout = sys.stderr          # the translator logs with print(): only the JSON answer goes to stdout
    texts = [str(t or "") for t in (req.get("texts") or [])]
    source = str(req.get("source") or "").lower()
    # an unknown language: the model is told to translate "from auto" (it detects); Google takes 'auto' as is
    tr = Translator(req.get("target") or "fr", source=source if source and source not in ("und", "multi") else "auto")
    segments = [{"start": 0.0, "end": 0.0, "text": t} for t in texts]
    out = tr.translate_segments(segments) if texts else []
    result = [str((s or {}).get("text") or texts[i]) for i, s in enumerate(out)] if len(out) == len(texts) else texts
    out_stream.write(json.dumps({"texts": result}, ensure_ascii=False).encode("utf-8"))
    out_stream.flush()
    return 0


if __name__ == "__main__":
    sys.exit(main())
