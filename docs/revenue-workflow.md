# Revenue workflow for a service business

Revenue is payment earned for delivering a legitimate product or service, not a
lead count, a quoted value, a simulated return, or a claim that an agent made money.
Start with customer demand and a measurable offer, then record what actually happened.

## From demand to payment

1. Review existing inbound requests for work the business can actually deliver.
   Record the scope, location, deadline and customer requirements in a local lead list.
2. Prepare a draft quote with supplied rates, quantities, direct costs and assumptions.
   Do not invent dimensions, prices or tax rules. Have the owner review the price,
   fulfillment capacity and margin before sending the quote.
3. Keep the stages distinct: open/quoted, won/accepted, closed/lost, paid, refunded.
   An accepted quote is not cash. Only the owner can confirm a booking or payment.
4. Record an explicit amount received when there is a receipt; reconcile it with
   payment records and refunds. Keep estimates separate from confirmed receipts.
   Do not store card numbers, bank credentials or wallet secrets in prompts or CSVs.
5. Review the resulting pipeline to decide which open inquiries merit a quote draft
   and which accepted jobs need scheduling. Avoid duplicate contacts. Require owner
   approval for external communications, ad spending, commitments and payment actions.

## Offline example

The fictional values below are test data, not actual revenue.

```csv
name,status,quote,paid_amount
Customer A,open,250.00,
Customer B,won,300.00,
Customer C,paid,400.00,350.00
```

Save the CSV locally as `leads.csv`. Ask Termux Code:

> Summarize the lead pipeline from leads.csv in pipeline.md. Keep quote value and
> recorded receipts separate. Do not contact anyone or make a payment.

The report lists the open quoted value ($250), won value ($300), paid-status row
value ($400), and recorded receipts ($350, not bank-verified). No amount is
guaranteed, and the report is not a substitute for reconciling business records.
