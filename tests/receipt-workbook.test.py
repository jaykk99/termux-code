"""Receipt parsing regressions; requires the receipt helper's openpyxl dependency."""
import runpy
import unittest
from pathlib import Path

amount = runpy.run_path(str(Path(__file__).resolve().parents[1] / "bin" / "receipt-workbook.py"))["amount"]


class ReceiptAmountTests(unittest.TestCase):
    def test_currency_code_symbol_and_grouped_amount(self):
        for row in ("TOTAL CAD 1,234.50", "Total: CAD $1,234.50", "Total C$1,234.50",
                    "Total CA$1,234.50", "Total $1,234.50", "Total 1,234.50"):
            with self.subTest(row=row):
                self.assertEqual(amount(row, "total"), 1234.50)

    def test_bare_labels_and_ambiguous_totals_still_need_review(self):
        for row in ("SUBTOTAL 8.00", "TOTAL\n5.00", "TOTAL CAD 5.00\nTOTAL USD 7.00"):
            with self.subTest(row=row):
                self.assertIsNone(amount(row, "total"))

    def test_sales_tax_with_currency_code(self):
        self.assertEqual(amount("Sales tax: CAD 2.40", "(?:sales tax|tax)"), 2.40)


if __name__ == "__main__":
    unittest.main()
