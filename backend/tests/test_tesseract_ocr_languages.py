from subprocess import CompletedProcess

from app.services import travel_document_scanner as scanner


def test_tesseract_uses_default_languages(monkeypatch):
    monkeypatch.delenv("OCR_LANGUAGES", raising=False)
    calls = []

    def fake_run(args, **_kwargs):
        calls.append(args)
        return CompletedProcess(args, 0, stdout=b"recognized text", stderr=b"")

    monkeypatch.setattr(scanner.subprocess, "run", fake_run)

    assert scanner.run_tesseract_ocr(b"image") == "recognized text"
    assert calls == [["tesseract", "stdin", "stdout", "-l", "eng+spa"]]


def test_tesseract_uses_ocr_languages_override(monkeypatch):
    monkeypatch.setenv("OCR_LANGUAGES", "deu+tha+eng+spa")
    calls = []

    def fake_run(args, **_kwargs):
        calls.append(args)
        return CompletedProcess(args, 0, stdout=b"recognized text", stderr=b"")

    monkeypatch.setattr(scanner.subprocess, "run", fake_run)

    assert scanner.run_tesseract_ocr(b"image") == "recognized text"
    assert calls == [["tesseract", "stdin", "stdout", "-l", "deu+tha+eng+spa"]]


def test_tesseract_empty_languages_fall_back_to_default(monkeypatch):
    monkeypatch.setenv("OCR_LANGUAGES", "  ")
    calls = []

    def fake_run(args, **_kwargs):
        calls.append(args)
        return CompletedProcess(args, 0, stdout=b"recognized text", stderr=b"")

    monkeypatch.setattr(scanner.subprocess, "run", fake_run)

    assert scanner.run_tesseract_ocr(b"image") == "recognized text"
    assert calls == [["tesseract", "stdin", "stdout", "-l", "eng+spa"]]


def test_tesseract_falls_back_without_language_selector(monkeypatch):
    monkeypatch.setenv("OCR_LANGUAGES", "deu+tha")
    calls = []

    def fake_run(args, **_kwargs):
        calls.append(args)
        if len(calls) == 1:
            return CompletedProcess(
                args,
                1,
                stdout=b"",
                stderr=b"Error: Tesseract couldn't load any languages!",
            )
        return CompletedProcess(args, 0, stdout=b"fallback text", stderr=b"")

    monkeypatch.setattr(scanner.subprocess, "run", fake_run)

    assert scanner.run_tesseract_ocr(b"image") == "fallback text"
    assert calls == [
        ["tesseract", "stdin", "stdout", "-l", "deu+tha"],
        ["tesseract", "stdin", "stdout"],
    ]
