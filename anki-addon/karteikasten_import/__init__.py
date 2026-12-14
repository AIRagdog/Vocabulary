"""Karteikasten-Import: Wiederholungen aus der Karteikasten-App (iPhone) in Anki einspielen.

Menü: Extras → „Karteikasten: Wiederholungen vom Handy einspielen …“
"""

from __future__ import annotations

from typing import Any

from aqt import mw
from aqt.operations import CollectionOp
from aqt.qt import QAction, qconnect
from aqt.utils import askUser, getFile, showInfo, showWarning

from anki.collection import Collection, OpChanges

from . import merge


class _Done:
    """Rückgabe für CollectionOp: Änderungen fürs Neuzeichnen + Zusammenfassung."""

    def __init__(self, changes: OpChanges, result: merge.Result) -> None:
        self.changes = changes
        self.result = result


def _run(path: str) -> None:
    try:
        data = merge.load(path)
    except Exception as exc:
        showWarning(f"Die Datei konnte nicht gelesen werden:\n\n{exc}", title="Karteikasten-Import")
        return

    n_rev = len(data.get("revlog", []))
    n_cards = len(data.get("cards", []))
    if not askUser(
        f"{n_rev} Wiederholungen und {n_cards} Karten vom Handy einspielen?\n\n"
        "Pro Karte gilt der neuere Lernstand: Karten, die du in Anki später gelernt hast, "
        "behalten ihren Anki-Stand. Vorher wird eine Sicherung deiner Sammlung angelegt "
        "(wiederherstellbar über Datei → Profil wechseln → Sicherung öffnen).",
        title="Karteikasten-Import",
    ):
        return

    def op(col: Collection) -> _Done:
        col.create_backup(backup_folder=mw.pm.backupFolder(), force=True, wait_for_completion=True)
        result = merge.apply_export(col, data)
        changes = OpChanges(card=True, browser_table=True, study_queues=True)
        return _Done(changes, result)

    def done(out: _Done) -> None:
        showInfo(
            "Fertig.\n\n" + out.result.summary()
            + "\n\nTipp: Exportiere deine Stapel jetzt als .apkg und importiere sie in der App, "
            "dann ist auch das Handy auf dem neuesten Stand.",
            title="Karteikasten-Import",
        )

    CollectionOp(parent=mw, op=op).success(done).run_in_background()


def on_import() -> None:
    path: Any = getFile(
        mw,
        "Export aus der Karteikasten-App wählen",
        cb=None,
        filter="Karteikasten-Export (*.json)",
        key="karteikasten_import",
    )
    if not path:
        return
    if isinstance(path, (list, tuple)):
        path = path[0]
    _run(str(path))


_action = QAction("Karteikasten: Wiederholungen vom Handy einspielen …", mw)
qconnect(_action.triggered, on_import)
mw.form.menuTools.addAction(_action)
