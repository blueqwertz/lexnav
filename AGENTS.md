# LexNav

## CI

Prüfe nach jedem Push auf `main` den CI-Lauf für den gepushten Commit.

```bash
run_id=$(gh run list --workflow ci.yml --branch main --event push --commit "$(git rev-parse HEAD)" --limit 1 --json databaseId --jq '.[0].databaseId // empty')
gh run watch "$run_id" --exit-status
```

Wenn GitHub noch keine Lauf-ID liefert, wiederhole die Abfrage nach kurzer Zeit.
Ein fehlgeschlagener Lauf hat Vorrang vor neuer Arbeit. Behebe den Fehler und prüfe den Lauf für den Korrektur-Commit.
