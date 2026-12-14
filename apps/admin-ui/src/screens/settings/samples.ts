// What "add sample" creates for payments and shipping: labelled as samples, so nobody takes them for real settings.
export const samplePaymentMethod = {
  name: 'Pay on delivery (sample)',
  additionalDetails: null,
  instructions: 'A sample method: orders stay unpaid until you mark them paid. Replace it in Settings → Payments.',
  active: true,
}

export const sampleShippingRate = {
  name: 'Standard shipping (sample)',
  priceCents: 500,
  freeAboveCents: 7500,
  active: true,
}
