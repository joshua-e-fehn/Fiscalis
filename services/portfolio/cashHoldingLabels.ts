type BankCashAccount = {
  name?: string;
  officialName?: string;
  currency: string;
  mask?: string;
};

type BrokerCashPosition = {
  name?: string;
  symbol: string;
  accountName?: string;
};

function usefulName(name: string | undefined, currency: string): string | undefined {
  const clean = name?.trim();
  return clean && clean.toUpperCase() !== currency.toUpperCase() ? clean : undefined;
}

function withCurrency(label: string, currency: string): string {
  const hasCurrency = label.toUpperCase().split(/[^\p{L}\p{N}]+/u).includes(currency.toUpperCase());
  return currency && !hasCurrency ? `${label} (${currency})` : label;
}

export function bankCashLabel(account: BankCashAccount, fallback: string): string {
  const name = usefulName(account.name, account.currency);
  if (name) return name;
  const officialName = usefulName(account.officialName, account.currency);
  const maskedFallback = account.mask?.trim() ? `${fallback} ••••${account.mask.trim()}` : fallback;
  return withCurrency(officialName ?? maskedFallback, account.currency);
}

export function brokerPositionCashLabel(position: BrokerCashPosition, fallback: string): string {
  const code = position.symbol.trim();
  const accountName = usefulName(position.accountName, code);
  const positionName = usefulName(position.name, code);
  if (accountName && positionName && accountName.toUpperCase() !== positionName.toUpperCase()) {
    return `${accountName} • ${withCurrency(positionName, code)}`;
  }
  return withCurrency(positionName ?? accountName ?? fallback, code);
}
