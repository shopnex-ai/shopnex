import type { MailingAddress, PickupPoint } from '@shopnex/orders/schema'
import { countryName } from '@/lib/countries'

// Postal block, one line per part (format is the same for every country for now)
export function AddressLines({ address }: { address: MailingAddress }) {
  const lines = [
    [address.firstName, address.lastName].filter(Boolean).join(' '),
    address.company,
    address.address1,
    address.address2,
    [address.zip, address.city].filter(Boolean).join(' '),
    address.province,
    countryName(address.countryCode),
    address.phone,
  ].filter(Boolean)
  return (
    <address className="text-sm not-italic leading-relaxed">
      {lines.map((line, i) => (
        <div key={i}>{line}</div>
      ))}
    </address>
  )
}

// A pickup point chosen at checkout (a carrier rate with pickup points): its name, then where it is
export function PickupPointLines({ point }: { point: PickupPoint }) {
  const lines = [
    point.name,
    point.address1,
    point.address2,
    [point.zip, point.city].filter(Boolean).join(' '),
    countryName(point.countryCode),
    point.openingHours,
  ].filter(Boolean)
  return (
    <address className="text-sm not-italic leading-relaxed">
      {lines.map((line, i) => (
        <div
          key={i}
          className={
            i === 0 ? 'font-medium' : i === lines.length - 1 && point.openingHours ? 'text-muted-foreground' : undefined
          }
        >
          {line}
        </div>
      ))}
    </address>
  )
}
