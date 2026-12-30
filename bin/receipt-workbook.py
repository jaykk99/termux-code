"""Offline receipt extraction. Preserve originals and flag ambiguous records."""
import argparse
import re
import shutil
import subprocess
import tempfile
from datetime import date
from pathlib import Path

from openpyxl import Workbook


def extract(path):
    def run(args):
        return subprocess.run(args, capture_output=True, text=True,
                              check=True, timeout=90).stdout

    if path.suffix.lower() != ".pdf":
        return run(["tesseract", str(path), "stdout"])
    text = run(["pdftotext", "-layout", str(path), "-"])
    if text.strip():
        return text
    with tempfile.TemporaryDirectory() as tmp:
        prefix = Path(tmp) / "page"
        run(["pdftoppm", "-r", "200", "-png", str(path), str(prefix)])
        return "\n".join(run(["tesseract", str(page), "stdout"])
                         for page in sorted(prefix.parent.glob("page-*.png")))


def amount(text, label):
    # Keep a value on the labeled row. Canadian receipts often use a code
    # or country-qualified symbol instead of a plain dollar sign.
    currency = r"(?:(?:CAD|USD|EUR|GBP)[ \t]+)?(?:(?:CA|C|US)?\$|[€£])?"
    pattern = rf"^[ \t]*{label}[: \t]+{currency}[ \t]*(\d+(?:,\d{{3}})*\.\d{{2}})[ \t]*$"
    values = re.findall(pattern, text, re.I | re.M)
    return float(values[0].replace(",", "")) if len(values) == 1 else None


def assemble(source, destination):
    book = Workbook()
    sheet = book.active
    sheet.title = "Receipts"
    sheet.append(["Source", "Vendor", "Date", "Tax", "Total", "Organized copy", "Review"])
    paths = sorted(p for p in source.rglob("*") if p.is_file() and
                   p.suffix.lower() in {".pdf", ".png", ".jpg", ".jpeg", ".tiff", ".tif", ".webp"})
    for path in paths:
        vendor = day = tax = total = copy = None
        issue = None
        try:
            text = extract(path)
            vendor = next((s.strip() for s in text.splitlines() if s.strip()), "")
            match = re.search(r"\b\d{4}-\d{2}-\d{2}\b", text)
            day = date.fromisoformat(match[0]) if match else None
            tax = amount(text, "(?:sales tax|tax)")
            total = amount(text, "(?:grand total|total)")
            if not vendor or not day or tax is None or total is None:
                issue = "Review vendor, ISO date, tax or total against original"
            else:
                slug = re.sub(r"[^\w-]+", "_", vendor)[:60].strip("_") or "Vendor"
                folder = destination / day.strftime("%Y-%m")
                folder.mkdir(exist_ok=True)
                stem = f"{day}_{slug}_{total:.2f}"
                target = folder / (stem + path.suffix.lower())
                n = 1
                while target.exists():
                    n += 1
                    target = folder / f"{stem}_{n}{path.suffix.lower()}"
                shutil.copyfile(path, target)
                copy = str(target.relative_to(destination))
        except (ValueError, OSError, subprocess.SubprocessError) as exc:
            issue = str(exc)
        sheet.append([str(path.relative_to(source)), vendor, day, tax, total, copy, issue])
        for cell in sheet[sheet.max_row]:
            if isinstance(cell.value, str):
                cell.data_type = "s"
    sheet.auto_filter.ref = sheet.dimensions
    sheet.freeze_panes = "A2"
    book.save(destination / "receipts.xlsx")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    args = parser.parse_args()
    source = args.source.resolve(strict=True)
    if not source.is_dir():
        parser.error("source must be a directory")
    destination = Path(tempfile.mkdtemp(prefix="receipt-workbook-", dir=source.parent))
    try:
        assemble(source, destination)
    except BaseException:
        shutil.rmtree(destination)
        raise
    print(destination / "receipts.xlsx")
