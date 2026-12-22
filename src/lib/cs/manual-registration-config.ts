export function isManualCsRegistrationPaused(): boolean {
  const value = process.env.CS_MANUAL_REGISTRATION_PAUSED?.trim().toLowerCase()
  return value === '1' || value === 'true' || value === 'yes' || value === 'on'
}
