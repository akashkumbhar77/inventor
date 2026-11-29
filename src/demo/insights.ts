import type { Branch, DemoProduct, DemoRecords } from './store.js';
import type { DemoLocale } from './locale.js';

/**
 * Simulated "AI" insights: explainable rules over the fictional demo data.
 * Each insight names its rule and evidence; it is a prompt for review, not a decision.
 */
export interface DemoInsight {
  id: string;
  rule: string;
  title: string;
  evidence: string;
  action: 'inventory' | 'receiving' | 'transfers' | 'returns' | 'activity';
}

const names: Record<Branch, string> = { 'branch-a': 'Branch A', 'branch-b': 'Branch B' };
const other = (branch: Branch): Branch => (branch === 'branch-a' ? 'branch-b' : 'branch-a');

export function buildInsights(products: readonly DemoProduct[], records: DemoRecords, branch: Branch, locale: DemoLocale = 'en'): DemoInsight[] {
  const t = (english: string, marathi: string) => locale === 'mr' ? marathi : english;
  const branchName = (value: Branch) => t(names[value], value === 'branch-a' ? 'शाखा अ' : 'शाखा ब');
  const insights: DemoInsight[] = [];
  const low = products.filter(product => product.stocks[branch] <= product.reorder);
  for (const product of low.slice(0, 3)) {
    const spare = product.stocks[other(branch)] - product.reorder;
    insights.push(spare >= 2
      ? { id: `balance-${product.sku}`, rule: t('Branch balance', 'शाखांमधील साठा'), title: t(`Move ${product.name} from ${names[other(branch)]}`, `${branchName(other(branch))} येथून ${product.name} आणा`), evidence: t(`${names[branch]} has ${product.stocks[branch]} (reorder level ${product.reorder}); ${names[other(branch)]} has ${product.stocks[other(branch)]}, about ${spare} above its reorder level.`, `${branchName(branch)} येथे ${product.stocks[branch]} नग आहेत (पुन्हा मागवण्याची मर्यादा ${product.reorder}); ${branchName(other(branch))} येथे ${product.stocks[other(branch)]} नग आहेत, म्हणजे तेथील मर्यादेपेक्षा सुमारे ${spare} नग जास्त.`), action: 'transfers' }
      : { id: `low-${product.sku}`, rule: t('Low stock', 'साठा कमी'), title: t(`Reorder ${product.name}`, `${product.name} पुन्हा मागवा`), evidence: t(`${names[branch]} has ${product.stocks[branch]}, at or below the reorder level of ${product.reorder}. ${names[other(branch)]} has no spare stock to transfer.`, `${branchName(branch)} येथे ${product.stocks[branch]} नग आहेत; हा साठा पुन्हा मागवण्याच्या ${product.reorder} नगांच्या मर्यादेइतका किंवा त्यापेक्षा कमी आहे. ${branchName(other(branch))} येथे हस्तांतरणासाठी अतिरिक्त साठा नाही.`), action: 'receiving' });
  }
  const sold = new Map<string, number>();
  for (const move of records.movements) if (move.kind === 'sale' && move.branch === branch) sold.set(move.name, (sold.get(move.name) ?? 0) - move.change);
  const top = [...sold.entries()].sort((first, second) => second[1] - first[1])[0];
  if (top) insights.push({ id: 'top-seller', rule: t('Sales since reset', 'पुन्हा सेट केल्यापासूनची विक्री'), title: t(`${top[0]} is selling fastest`, `${top[0]} ची विक्री सर्वाधिक आहे`), evidence: t(`${top[1]} sold at ${names[branch]} since the demo was reset. Check it stays above its reorder level.`, `प्रात्यक्षिक पुन्हा सेट केल्यापासून ${branchName(branch)} येथे ${top[1]} नग विकले गेले. साठा पुन्हा मागवण्याच्या मर्यादेपेक्षा जास्त आहे का ते तपासा.`), action: 'inventory' });
  const unfit = records.returns.filter(item => item.branch === branch).flatMap(item => item.lines).filter(line => !line.resaleable);
  if (unfit.length) insights.push({ id: 'unfit-returns', rule: t('Returns review', 'परताव्याची तपासणी'), title: t(`${unfit.reduce((sum, line) => sum + line.quantity, 0)} returned unit(s) not fit for resale`, `परत आलेले ${unfit.reduce((sum, line) => sum + line.quantity, 0)} नग पुन्हा विक्रीस अयोग्य`), evidence: t(`Items: ${[...new Set(unfit.map(line => line.name))].join(', ')}. Decide on warranty or supplier return; they are kept out of sellable stock.`, `वस्तू: ${[...new Set(unfit.map(line => line.name))].join(', ')}. हमी किंवा पुरवठादाराकडे परतावा याबाबत निर्णय घ्या; या वस्तू विक्रीयोग्य साठ्यात नाहीत.`), action: 'returns' });
  const open = records.transfers.filter(item => item.status === 'discrepancy' && (item.from === branch || item.to === branch));
  if (open.length) insights.push({ id: 'transfer-discrepancy', rule: t('Transfer discrepancy', 'हस्तांतरणातील तफावत'), title: t(`${open.length} transfer(s) arrived short`, `${open.length} हस्तांतरणांमध्ये माल कमी आला`), evidence: locale === 'mr' ? open.map(item => `${item.transferNo}: ${item.name} चे ${item.quantity} पैकी ${item.shortQuantity} नग मिळाले नाहीत`).join('; ') + '. तपासणी आवश्यक आहे; हा नुकसानाचा पुरावा नाही.' : open.map(item => `${item.transferNo}: ${item.shortQuantity} of ${item.quantity} ${item.name} not received`).join('; ') + '. This needs review; it is not proof of loss.', action: 'transfers' });
  return insights;
}
