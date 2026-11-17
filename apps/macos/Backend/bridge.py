"""Entry point bundled by build-app.sh (PyInstaller). The protocol lives in ris_core.bridge;
the macOS app never sends `hello`, so offsets stay in UTF-16 units as before."""

from ris_core.bridge import main

if __name__ == "__main__":
    main()
