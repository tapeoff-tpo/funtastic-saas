import { redirect } from 'next/navigation'

export default async function LegacyShipmentCostsPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { shipment } = await searchParams
  const selected = Array.isArray(shipment) ? shipment[0] : shipment
  redirect(selected ? `/purchasing/shipment-costs?shipment=${encodeURIComponent(selected)}` : '/purchasing/shipment-costs')
}
