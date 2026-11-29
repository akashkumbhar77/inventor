const ones = [
  '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
  'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen',
] as const;

const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'] as const;

function twoDigitWords(value: number): string {
  if (value < 20) return ones[value] ?? '';
  const ten = tens[Math.floor(value / 10)] ?? '';
  const unit = ones[value % 10] ?? '';
  return unit ? `${ten} ${unit}` : ten;
}

function integerToIndianWords(value: number): string {
  if (value === 0) return 'Zero';
  const parts: string[] = [];
  let remaining = Math.trunc(value);

  const crores = Math.floor(remaining / 10_000_000);
  if (crores > 0) {
    parts.push(`${integerToIndianWords(crores)} Crore`);
    remaining %= 10_000_000;
  }

  const lakhs = Math.floor(remaining / 100_000);
  if (lakhs > 0) {
    parts.push(`${twoDigitWords(lakhs)} Lakh`);
    remaining %= 100_000;
  }

  const thousands = Math.floor(remaining / 1_000);
  if (thousands > 0) {
    parts.push(`${twoDigitWords(thousands)} Thousand`);
    remaining %= 1_000;
  }

  const hundreds = Math.floor(remaining / 100);
  if (hundreds > 0) {
    parts.push(`${ones[hundreds]} Hundred`);
    remaining %= 100;
  }

  if (remaining > 0) {
    parts.push(twoDigitWords(remaining));
  }

  return parts.join(' ');
}

export function amountInIndianWords(paise: number): string {
  const safePaise = Math.max(0, Math.round(paise));
  const rupees = Math.floor(safePaise / 100);
  const remainderPaise = safePaise % 100;
  const rupeePart = integerToIndianWords(rupees);
  if (remainderPaise === 0) return `INR ${rupeePart} Only`;
  return `INR ${rupeePart} and ${twoDigitWords(remainderPaise)} Paise Only`;
}

export function formatInvoiceAmount(paise: number): string {
  const negative = paise < 0;
  const absolute = Math.abs(paise) / 100;
  const formatted = absolute.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return negative ? `(-)${formatted}` : formatted;
}
