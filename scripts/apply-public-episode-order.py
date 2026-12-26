"""Re-index a TV series' seasons and episodes in vault-raggae using the local IMDb dump.

Reads title.episode.tsv.gz, title.basics.tsv.gz, and title.ratings.tsv.gz locally (zero online catalog API calls),
matches IMDb episodes to any already-cached online catalog episode metadata (overview, still_path, air_date,
crew, guest_stars, etc.) by normalized title, and locks the resulting order with order_locked="imdb".
"""

import argparse
import difflib
import gzip
import json
import re
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

PLACEHOLDER_TITLE_RE = re.compile(r"^Episode #\d+\.\d+$", re.IGNORECASE)
PART_SUFFIX_RE = re.compile(r"\s*\((?:\d+|I|II|III|IV|V|VI|Part\s*\d+)\)\s*$", re.IGNORECASE)
NON_ALNUM_RE = re.compile(r"[^a-z0-9]+")


def normalize_title(title: str) -> str:
    """Normalize episode title for fuzzy matching between IMDb and the online catalog."""
    s = (title or "").strip()
    s = PART_SUFFIX_RE.sub("", s)
    s = s.replace("s***", "shit").replace("S***", "shit")
    s = s.replace("&", " and ")
    s = s.lower()
    return NON_ALNUM_RE.sub("", s)


def load_imdb_episodes(imdb_id: str, films_dir: Path) -> dict[int, list[dict]]:
    """Load aired seasons >= 1 and episodes >= 1 for parentTconst == imdb_id from local IMDb TSVs."""
    ep_map: dict[str, tuple[int, int]] = {}
    ep_path = films_dir / "title.episode.tsv.gz"
    with gzip.open(ep_path, "rt", encoding="utf-8") as f:
        next(f)
        for line in f:
            tconst, parent, season, ep = line.rstrip("\n").split("\t")
            if parent == imdb_id and season.isdigit() and ep.isdigit():
                sn, en = int(season), int(ep)
                if sn >= 1 and en >= 1:
                    ep_map[tconst] = (sn, en)

    basics: dict[str, dict] = {}
    basics_path = films_dir / "title.basics.tsv.gz"
    with gzip.open(basics_path, "rt", encoding="utf-8") as f:
        next(f)
        for line in f:
            parts = line.rstrip("\n").split("\t")
            tconst = parts[0]
            if tconst in ep_map:
                yr = int(parts[5]) if parts[5].isdigit() else None
                rt = int(parts[7]) if len(parts) > 7 and parts[7].isdigit() else None
                basics[tconst] = {
                    "tconst": tconst,
                    "primaryTitle": parts[2],
                    "startYear": yr,
                    "runtimeMinutes": rt,
                }

    ratings: dict[str, tuple[float, int]] = {}
    ratings_path = films_dir / "title.ratings.tsv.gz"
    with gzip.open(ratings_path, "rt", encoding="utf-8") as f:
        next(f)
        for line in f:
            tconst, avg, votes = line.rstrip("\n").split("\t")
            if tconst in ep_map:
                ratings[tconst] = (float(avg), int(votes))

    seasons: dict[int, list[dict]] = {}
    for tconst, (sn, en) in ep_map.items():
        b = basics.get(tconst, {"tconst": tconst, "primaryTitle": f"Episode {en}", "startYear": None, "runtimeMinutes": None})
        avg, votes = ratings.get(tconst, (0.0, 0))
        seasons.setdefault(sn, []).append({
            "tconst": tconst,
            "season": sn,
            "episode": en,
            "title": b["primaryTitle"],
            "year": b["startYear"],
            "runtime": b["runtimeMinutes"],
            "rating": avg,
            "votes": votes,
        })

    # Drop unannounced placeholder seasons (e.g., all "Episode #21.1" with no year or year > 2026)
    cleaned: dict[int, list[dict]] = {}
    for sn, eps in sorted(seasons.items()):
        eps.sort(key=lambda x: x["episode"])
        all_placeholder = all(
            PLACEHOLDER_TITLE_RE.match(e["title"]) and (e["year"] is None or e["year"] > 2026)
            for e in eps
        )
        if not all_placeholder:
            cleaned[sn] = eps
    return cleaned


def http_json(url: str, method: str = "GET", body: dict | None = None) -> dict:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {"X-VW-Project": "vault-streaming"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def index_cached_catalog_episodes(en_blob: dict) -> tuple[dict[str, list[dict]], list[dict]]:
    """Index all cached online catalog episodes from season_details (>= 1) for matching."""
    by_norm: dict[str, list[dict]] = {}
    all_eps: list[dict] = []
    sd = en_blob.get("season_details") or {}
    for skey, sdata in sd.items():
        if not str(skey).isdigit() or int(skey) < 1:
            continue
        for ep in (sdata or {}).get("episodes") or []:
            norm = normalize_title(ep.get("name") or "")
            rec = {"norm": norm, "ep": ep}
            by_norm.setdefault(norm, []).append(rec)
            all_eps.append(rec)
    return by_norm, all_eps


def pick_best_candidate(cands: list[dict], imdb_ep: dict, used_ids: set[int]) -> dict | None:
    avail = [c for c in cands if id(c["ep"]) not in used_ids] or cands
    if not avail:
        return None
    if imdb_ep["year"] is not None:
        year_matches = [
            c for c in avail
            if (c["ep"].get("air_date") or "").startswith(str(imdb_ep["year"]))
        ]
        if year_matches:
            return year_matches[0]
    return avail[0]


def match_catalog_episode(imdb_ep: dict, by_norm: dict[str, list[dict]], all_eps: list[dict], used_ids: set[int]) -> dict | None:
    norm = normalize_title(imdb_ep["title"])
    if norm and norm in by_norm:
        cand = pick_best_candidate(by_norm[norm], imdb_ep, used_ids)
        if cand:
            used_ids.add(id(cand["ep"]))
            return cand["ep"]

    best_score = 0.0
    best_cand = None
    for rec in all_eps:
        if id(rec["ep"]) in used_ids or not rec["norm"] or not norm:
            continue
        ratio = difflib.SequenceMatcher(None, norm, rec["norm"]).ratio()
        if imdb_ep["year"] is not None and (rec["ep"].get("air_date") or "").startswith(str(imdb_ep["year"])):
            ratio += 0.05
        if ratio > best_score:
            best_score = ratio
            best_cand = rec

    if best_cand and best_score >= 0.82:
        used_ids.add(id(best_cand["ep"]))
        return best_cand["ep"]
    return None


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--imdb-id", required=True, help="Series imdbId (e.g. tt0397306)")
    ap.add_argument("--films-dir", type=Path, default=Path(r"G:\Catalogs\Sources\films"))
    ap.add_argument("--raggae-url", default="http://127.0.0.1:8750")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    imdb_id = args.imdb_id if args.imdb_id.startswith("tt") else f"tt{args.imdb_id}"
    catalog_id = f"imdb:{imdb_id}"

    imdb_seasons = load_imdb_episodes(imdb_id, args.films_dir)
    if not imdb_seasons:
        raise SystemExit(f"No episodes found for {imdb_id} in {args.films_dir}")

    item = http_json(f"{args.raggae_url}/v1/catalog/{catalog_id}?raw=true")
    catalog_raw = dict((item.get("raw_enrichment") or {}).get("tmdb") or {})
    en_blob = dict(catalog_raw.get("en-US") or {})
    by_norm, all_eps = index_cached_catalog_episodes(en_blob)

    now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    used_ids: set[int] = set()
    matched_count = 0
    total_eps = 0
    unmatched: list[str] = []

    new_seasons_summary: list[dict] = []
    # Preserve Season 0 (Specials) if present
    for old_s in en_blob.get("seasons") or []:
        if old_s.get("season_number") == 0:
            new_seasons_summary.append(old_s)
            break

    old_sd = en_blob.get("season_details") or {}
    new_sd: dict[str, dict | None] = {}
    if "0" in old_sd:
        new_sd["0"] = old_sd["0"]

    for sn, eps in sorted(imdb_seasons.items()):
        built_eps: list[dict] = []
        for iep in eps:
            total_eps += 1
            t_ep = match_catalog_episode(iep, by_norm, all_eps, used_ids)
            if t_ep:
                matched_count += 1
                ep_obj = dict(t_ep)
                ep_obj["episode_number"] = iep["episode"]
                ep_obj["imdb_id"] = iep["tconst"]
                if not ep_obj.get("name"):
                    ep_obj["name"] = iep["title"]
            else:
                unmatched.append(f"S{sn:02d}E{iep['episode']:02d} ({iep['tconst']}): {iep['title']} [{iep['year']}]")
                ep_obj = {
                    "id": None,
                    "imdb_id": iep["tconst"],
                    "episode_number": iep["episode"],
                    "name": iep["title"],
                    "overview": None,
                    "air_date": f"{iep['year']}-01-01" if iep["year"] else None,
                    "vote_average": iep["rating"],
                    "vote_count": iep["votes"],
                    "runtime": iep["runtime"],
                    "still_path": None,
                    "episode_type": "standard",
                    "production_code": None,
                    "crew": [],
                    "guest_stars": [],
                }
            built_eps.append(ep_obj)

        first_air = next((e.get("air_date") for e in built_eps if e.get("air_date")), None)
        new_seasons_summary.append({
            "season_number": sn,
            "name": f"Season {sn}",
            "episode_count": len(built_eps),
            "air_date": first_air,
            "poster_path": None,
        })
        new_sd[str(sn)] = {
            "id": None,
            "name": f"Season {sn}",
            "overview": None,
            "air_date": first_air,
            "poster_path": None,
            "vote_average": 0,
            "order_locked": "imdb",
            "fetched_at": now_iso,
            "episodes": built_eps,
        }

    # Clear stale higher season_details keys so _merge does not leave old online catalog seasons behind
    for old_k in old_sd:
        if str(old_k).isdigit() and int(old_k) >= 1 and int(old_k) not in imdb_seasons:
            new_sd[str(old_k)] = None

    print(f"Series: {item.get('title')} ({catalog_id})")
    print(f"IMDb seasons: {len(imdb_seasons)}, total episodes: {total_eps}, matched the online catalog metadata: {matched_count}/{total_eps} ({(matched_count / total_eps * 100):.1f}%)")
    for sn, eps in sorted(imdb_seasons.items()):
        print(f"  S{sn:02d}: {len(eps):2d} eps | E01={eps[0]['title']} ({eps[0]['year']})")
    if unmatched:
        print(f"Unmatched ({len(unmatched)}):")
        for u in unmatched[:20]:
            print(f"  - {u}")

    if args.dry_run:
        print("\n[dry-run] No changes written to vault-raggae.")
        return

    en_updated = dict(en_blob)
    en_updated["seasons"] = new_seasons_summary
    en_updated["season_details"] = new_sd
    en_updated["number_of_seasons"] = len(imdb_seasons)
    en_updated["number_of_episodes"] = total_eps
    en_updated["order_locked"] = "imdb"
    en_updated["fetched_at"] = now_iso

    updated_catalog = {"en-US": en_updated}
    if isinstance(catalog_raw.get("fr-FR"), dict):
        fr_updated = dict(catalog_raw["fr-FR"])
        fr_updated["seasons"] = new_seasons_summary
        fr_updated["number_of_seasons"] = len(imdb_seasons)
        fr_updated["number_of_episodes"] = total_eps
        fr_updated["order_locked"] = "imdb"
        fr_updated["fetched_at"] = now_iso
        updated_catalog["fr-FR"] = fr_updated

    payload = {
        "items": [{
            "catalog_id": catalog_id,
            "category": "tv",
            "title": item.get("title") or "Untitled",
            "source": "imdb",
            "raw_enrichment": {"tmdb": updated_catalog},
        }]
    }
    res = http_json(f"{args.raggae_url}/v1/catalog/ingest", method="POST", body=payload)
    print("\nIngest response:", json.dumps(res))

    verify = http_json(f"{args.raggae_url}/v1/catalog/{catalog_id}?raw=true")
    v_en = ((verify.get("raw_enrichment") or {}).get("tmdb") or {}).get("en-US") or {}
    print("Verified order_locked:", v_en.get("order_locked"), "| seasons:", len(v_en.get("seasons") or []), "| S6 eps:", len(((v_en.get("season_details") or {}).get("6") or {}).get("episodes") or []))


if __name__ == "__main__":
    main()
