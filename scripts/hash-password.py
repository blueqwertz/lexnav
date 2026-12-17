"""Print a password hash for LEXNAV_APP_USERS (App-Login, ris_core.gate).

Usage: uv run python scripts/hash-password.py
Then set LEXNAV_APP_USERS="name:<hash>" (several users: separate entries with commas).
The password is read without echo and never stored.
"""

import getpass
import sys

from ris_core.gate import hash_password


def main() -> int:
    password = getpass.getpass("Passwort: ")
    if getpass.getpass("Passwort wiederholen: ") != password:
        print("Die Passwörter stimmen nicht überein.", file=sys.stderr)
        return 1
    if not password:
        print("Ein leeres Passwort ist nicht erlaubt.", file=sys.stderr)
        return 1
    print(hash_password(password))
    print('Setze LEXNAV_APP_USERS="name:<hash>" (mehrere Einträge durch Komma trennen).', file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
