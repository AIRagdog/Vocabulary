"""Spielt Wiederholungen aus der Karteikasten-App (iPhone) in eine Anki-Sammlung ein.

Regeln:
- Jede Wiederholung vom Handy wird in Ankis Verlauf (revlog) übernommen – mit derselben ID,
  doppelte Einträge werden erkannt. Mehrfaches Einspielen derselben Datei schadet also nicht.
- Den Lernstand einer Karte (Fälligkeit, Intervall, Stabilität, Schwierigkeit) übernimmt Anki nur,
  wenn die letzte Wiederholung auf dem Handy neuer ist als die letzte Wiederholung in Anki.
- Ist FSRS eingeschaltet, berechnet Anki Stabilität und Schwierigkeit anschließend selbst aus dem
  zusammengeführten Verlauf. Wurde eine Karte auf beiden Geräten gelernt, zählen so alle Wiederholungen.

Dieses Modul nutzt nur das `anki`-Paket (kein Qt) und lässt sich deshalb auch ohne Oberfläche testen.
"""

from __future__ import annotations

import json
import math
from dataclasses import dataclass, field
from typing import Any

from anki.cards import FSRSMemoryState
from anki.collection import Collection
from anki.errors import NotFoundError

FORMAT = "karteikasten-anki-reviews"
SUPPORTED_VERSIONS = (2,)
TOLERANCE_MS = 2000  # Zeitstempel in Anki haben Sekunden-Auflösung

# Kartenzustände der App (wie FSRS) -> Ankis card.type
STATE_LEARNING, STATE_REVIEW, STATE_RELEARNING = 1, 2, 3


@dataclass
class Result:
    revlog_added: int = 0
    revlog_present: int = 0
    revlog_missing_card: int = 0
    cards_from_phone: int = 0
    cards_kept_anki: int = 0
    cards_missing: int = 0
    suspension_changes: int = 0
    memory_recomputed: int = 0
    warnings: list[str] = field(default_factory=list)

    def summary(self) -> str:
        lines = [
            f"{self.revlog_added} Wiederholungen in den Verlauf übernommen"
            + (f" ({self.revlog_present} waren schon vorhanden)" if self.revlog_present else ""),
            f"{self.cards_from_phone} Karten auf den Stand vom Handy gebracht",
        ]
        if self.cards_kept_anki:
            lines.append(f"{self.cards_kept_anki} Karten behalten ihren Anki-Stand (in Anki zuletzt gelernt)")
        if self.suspension_changes:
            lines.append(f"{self.suspension_changes} Karten gesperrt/entsperrt wie auf dem Handy")
        if self.cards_missing or self.revlog_missing_card:
            lines.append(
                f"{self.cards_missing} Karten gibt es in Anki nicht mehr (übersprungen)"
            )
        lines.extend(self.warnings)
        return "\n".join("• " + line for line in lines)


def load(path: str) -> dict[str, Any]:
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    if not isinstance(data, dict) or data.get("format") != FORMAT:
        raise ValueError("Das ist keine Export-Datei der Karteikasten-App.")
    if data.get("version") not in SUPPORTED_VERSIONS:
        raise ValueError(
            "Diese Export-Datei stammt aus einer anderen App-Version. "
            "Bitte die App aktualisieren und neu exportieren."
        )
    return data


def _anki_last_review_ms(col: Collection, cid: int, exclude: set[int]) -> int:
    """Letzte eigene Wiederholung in Anki (Wiederholungen vom Handy ausgenommen)."""
    rows = col.db.list(
        "select id from revlog where cid = ? and ease between 1 and 4 and type between 0 and 3",
        cid,
    )
    own = [r for r in rows if r not in exclude]
    return max(own) if own else 0


def _insert_revlog(col: Collection, e: dict[str, Any]) -> int | None:
    """Fügt einen Verlaufseintrag ein. Liefert die verwendete ID oder None, wenn schon vorhanden."""
    rid, cid = int(e["id"]), int(e["cid"])
    owner = col.db.scalar("select cid from revlog where id = ?", rid)
    if owner == cid:
        return None
    if owner is not None:
        # Kollision mit einer anderen Karte in derselben Millisekunde: schon früher verschoben eingefügt?
        if col.db.scalar(
            "select 1 from revlog where cid = ? and id between ? and ? and ease = ?",
            cid, rid, rid + 1000, int(e["ease"]),
        ):
            return None
        while col.db.scalar("select 1 from revlog where id = ?", rid):
            rid += 1
    col.db.execute(
        "insert into revlog (id, cid, usn, ease, ivl, lastIvl, factor, time, type) values (?,?,?,?,?,?,?,?,?)",
        rid, cid, -1, int(e["ease"]), int(e["ivl"]), int(e["lastIvl"]),
        int(e["factor"]), int(e["time"]), int(e["type"]),
    )
    return rid


def apply_export(col: Collection, data: dict[str, Any]) -> Result:
    res = Result()
    revlog: list[dict[str, Any]] = sorted(data.get("revlog", []), key=lambda e: e["id"])
    cards: list[dict[str, Any]] = data.get("cards", [])
    phone_ids: dict[int, set[int]] = {}
    for e in revlog:
        phone_ids.setdefault(int(e["cid"]), set()).add(int(e["id"]))

    existing = set(
        col.db.list(
            "select id from cards where id in (%s)" % ",".join(str(int(c)) for c in phone_ids)
        )
    ) if phone_ids else set()

    # 1) Stand vor dem Einfügen merken: letzte Anki-eigene Wiederholung je Karte
    anki_last = {
        int(c["id"]): _anki_last_review_ms(col, int(c["id"]), phone_ids.get(int(c["id"]), set()))
        for c in cards
    }

    # 2) Verlauf vom Handy einfügen
    added_per_card: dict[int, list[dict[str, Any]]] = {}
    for e in revlog:
        cid = int(e["cid"])
        if cid not in existing:
            res.revlog_missing_card += 1
            continue
        if _insert_revlog(col, e) is None:
            res.revlog_present += 1
        else:
            res.revlog_added += 1
            added_per_card.setdefault(cid, []).append(e)

    # 3) Kartenstand übernehmen, wo das Handy neuer ist
    today = col.sched.today
    next_day_at = col.sched.day_cutoff  # Sekunden, Beginn des nächsten Lerntags
    day_start = next_day_at - 86400
    fsrs_on = bool(col.get_config("fsrs", False))

    def day_of(ms: int) -> int:
        return today + math.floor((ms / 1000 - day_start) / 86400)

    changed = []
    for c in cards:
        cid = int(c["id"])
        try:
            card = col.get_card(cid)
        except NotFoundError:
            res.cards_missing += 1
            continue
        dirty = False
        added = added_per_card.get(cid, [])
        if added:
            card.reps += len(added)
            card.lapses += sum(1 for e in added if int(e["type"]) == 1 and int(e["ease"]) == 1)
            dirty = True

        phone_last = int(c.get("lastReviewAt") or 0)
        state = int(c.get("state", 0))
        if phone_last and state in (STATE_LEARNING, STATE_REVIEW, STATE_RELEARNING) \
                and phone_last > anki_last.get(cid, 0) + TOLERANCE_MS:
            if card.odid:  # aus gefiltertem Stapel zurückholen
                card.did, card.odid, card.odue = card.odid, 0, 0
            due_ms = int(c["dueAt"])
            if state == STATE_REVIEW:
                card.type, card.queue = 2, 2
                card.ivl = max(1, round(float(c.get("scheduledDays") or 1)))
                card.due = day_of(due_ms)
                card.left = 0
            else:
                card.type = 1 if state == STATE_LEARNING else 3
                if due_ms // 1000 < next_day_at:
                    card.queue, card.due = 1, due_ms // 1000
                else:
                    card.queue, card.due = 3, day_of(due_ms)
                card.left = max(1, int(c.get("remainingSteps") or 1))
            if c.get("stability") and c.get("difficulty"):
                card.memory_state = FSRSMemoryState(
                    stability=float(c["stability"]), difficulty=float(c["difficulty"])
                )
            card.last_review_time = phone_last // 1000
            res.cards_from_phone += 1
            dirty = True
        elif phone_last:
            res.cards_kept_anki += 1

        # Sperren/Entsperren: gilt, wenn die Änderung auf dem Handy jünger ist als Ankis letzte Kartenänderung
        phone_mod = int(c.get("mod") or 0)
        want_suspended = bool(c.get("suspended"))
        if phone_mod and phone_mod > card.mod * 1000 + TOLERANCE_MS and want_suspended != (card.queue == -1):
            if want_suspended:
                card.queue = -1
            elif card.type in (1, 3):
                # Lernkarte: Fälligkeit in Sekunden (heute) oder als Tagesnummer (spätere Tage)
                card.queue = 1 if card.due > 1_000_000_000 else 3
            else:
                card.queue = card.type  # 0 neu, 2 Wiederholung
            res.suspension_changes += 1
            dirty = True

        if dirty:
            changed.append(card)

    # 4) Stabilität/Schwierigkeit aus dem zusammengeführten Verlauf neu berechnen (wie Anki selbst)
    if fsrs_on:
        for card in changed:
            if not added_per_card.get(card.id):
                continue
            try:
                resp = col._backend.compute_memory_state(card.id)
                if resp.HasField("state"):
                    card.memory_state = FSRSMemoryState(
                        stability=resp.state.stability, difficulty=resp.state.difficulty
                    )
                    res.memory_recomputed += 1
            except Exception as exc:  # ältere/neuere Anki-Versionen: Werte vom Handy behalten
                res.warnings.append(f"Neuberechnung übersprungen: {exc}")
                break

    if changed:
        col.update_cards(changed, skip_undo_entry=True)
    return res
