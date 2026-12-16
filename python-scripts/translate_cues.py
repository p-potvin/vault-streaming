"""Translate subtitle cue texts (vault-streaming: AI subtitles from the Moments transcript).

stdin:  {"source": "en" | "und", "target": "fr", "texts": ["...", ...]}
stdout: {"texts": ["...", ...]}  (same length and order; a line that fails stays in its source language)

Uses vault-commander's cli/utils/hf_translate.py, the module behind `vw better-subtitles`, so both send the same
prompt (operator, Wed 16 Dec 2026): translate, and fix ASR mistakes word by word (punctuation, accents, conjugations,
homonyms, misheard words and names) without changing the sentences; cues kept one to one as a JSON object, a chunk
whose keys come back wrong is split in half and retried. Model: VW_HF_TRANSLATE_MODEL, default
openai/gpt-oss-120b:cheapest; token from HF_TOKEN or the `hf auth login` file.

vault-commander is found as src/ai-subtitles.js finds it (VW_COMMANDER_DIR, then Desktop\\Github Repos\\vault-commander,
then a sibling folder). Without it, or when it fails, vw_media.translate.Translator (plain prompt, Google fallback).
"""

import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
os.environ.setdefault("VW_HF_TRANSLATE_MODEL", "openai/gpt-oss-120b:cheapest")


def commander_utils():
    """vault-commander's cli/utils folder, or None."""
    roots = [
        os.environ.get("VW_COMMANDER_DIR") or "",
        os.path.join(os.environ.get("USERPROFILE") or os.path.expanduser("~"), "Desktop", "Github Repos", "vault-commander"),
        os.path.join(HERE, "..", "..", "vault-commander"),
    ]
    for root in roots:
        utils = os.path.join(root, "cli", "utils") if root else ""
        if utils and os.path.isfile(os.path.join(utils, "hf_translate.py")):
            return os.path.abspath(utils)
    return None


def translate_with_commander(texts, source, target):
    utils = commander_utils()
    if not utils:
        raise RuntimeError("vault-commander's hf_translate.py not found")
    sys.path.insert(0, utils)
    import hf_translate  # noqa: E402 (vault-commander)

    return hf_translate.translate_many(texts, target=target, source=source)


def translate_with_vw_media(texts, source, target):
    from vw_media.translate import Translator  # noqa: E402

    # an unknown language: the model is told to translate "from auto" (it detects); Google takes 'auto' as is
    tr = Translator(target, source=source or "auto")
    out = tr.translate_segments([{"start": 0.0, "end": 0.0, "text": t} for t in texts])
    return [str((s or {}).get("text") or texts[i]) for i, s in enumerate(out)] if len(out) == len(texts) else texts


def main() -> int:
    req = json.loads(sys.stdin.buffer.read().decode("utf-8") or "{}")
    out_stream = sys.stdout.buffer
    sys.stdout = sys.stderr          # the translators log with print(): only the JSON answer goes to stdout
    texts = [str(t or "") for t in (req.get("texts") or [])]
    source = str(req.get("source") or "").lower()
    source = source if source and source not in ("und", "multi", "auto") else None
    target = req.get("target") or "fr"
    result = texts
    if texts:
        try:
            result = translate_with_commander(texts, source, target)
        except Exception as err:  # noqa: BLE001 - any failure falls back to the plain translator
            sys.stderr.write(f"[translate_cues] hf_translate failed ({err}); plain translator instead\n")
            result = translate_with_vw_media(texts, source, target)
    if len(result) != len(texts):
        result = texts
    out_stream.write(json.dumps({"texts": [str(t) for t in result]}, ensure_ascii=False).encode("utf-8"))
    out_stream.flush()
    return 0


if __name__ == "__main__":
    sys.exit(main())
