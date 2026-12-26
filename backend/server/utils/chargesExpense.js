// The rules of a charges expense (money already paid from a cash account), shared by the request
// validator and the service so the two can not disagree.
const { isPaymentAccountEligible } = require('./accountingConstants');

/** An account a charges expense can be paid from: an ACTIVE Cash / Cash-Equivalent account. */
const isChargesCashAccountEligible = account => !!account && account.isActive !== false && isPaymentAccountEligible(account);

const present = value => value !== undefined && value !== null && value !== '';

/**
 * Why a charges request is refused, or null. Anything that would create a payable, a tax split or a
 * second entry is refused rather than silently ignored.
 */
const chargesRefusal = ({ vendor, liabilityAccount, vatPercentage, withholdingTaxCode, withholdingTaxPercentage, payment }) => {
  if (present(vendor)) return 'A charges expense has no vendor.';
  if (present(liabilityAccount)) return 'A charges expense has no liability account.';
  if (Number(vatPercentage) > 0) return 'VAT is not recorded separately on charges: enter the full amount paid, VAT included.';
  if (present(withholdingTaxCode) || Number(withholdingTaxPercentage) > 0) return 'Withholding tax does not apply to charges.';
  if (present(payment)) return 'A charges expense is already paid from its cash account and takes no separate payment.';
  return null;
};

module.exports = { isChargesCashAccountEligible, chargesRefusal };
