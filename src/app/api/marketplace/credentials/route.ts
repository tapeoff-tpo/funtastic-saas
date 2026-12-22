import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath } from 'next/cache'
import { createClient } from '@/lib/auth/server'
import { storeCredential } from '@/lib/auth/admin'
import { marketplaceRegistry } from '@/lib/marketplace/registry'
import { db } from '@/lib/db'
import { marketplaceConnections } from '@/lib/db/schema'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { safeDeleteMarketplaceConnection } from '@/lib/marketplace/connection-lifecycle'

/**
 * POST /api/marketplace/credentials
 *
 * Store marketplace credentials in Vault and create a marketplace_connections row.
 *
 * Body: { marketplaceId: string, credentials: Record<string, string> }
 */
export async function POST(request: NextRequest) {
  // Verify auth
  const supabase = await createClient()
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()

  if (authError || !user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const workspaceUserId = await getWorkspaceUserId(user.id)

  // Parse and validate body
  let body: { marketplaceId: string; credentials: Record<string, string> }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const { marketplaceId, credentials } = body

  if (!marketplaceId || !credentials || typeof credentials !== 'object') {
    return NextResponse.json(
      { error: 'marketplaceId and credentials are required' },
      { status: 400 }
    )
  }

  // Validate marketplace is registered
  if (!marketplaceRegistry.has(marketplaceId)) {
    return NextResponse.json(
      { error: `Unknown marketplace: ${marketplaceId}` },
      { status: 400 }
    )
  }

  const config = marketplaceRegistry.get(marketplaceId).config

  // Verify all required credentials are provided
  const missing = config.requiredCredentials.filter(
    (key) => !credentials[key] || credentials[key].trim() === ''
  )
  if (missing.length > 0) {
    return NextResponse.json(
      { error: `Missing required credentials: ${missing.join(', ')}` },
      { status: 400 }
    )
  }

  // Store each credential in Vault
  const vaultSecretNames: string[] = []
  try {
    for (const [key, secret] of Object.entries(credentials)) {
      if (config.requiredCredentials.includes(key)) {
        await storeCredential(marketplaceId, workspaceUserId, key, secret)
        vaultSecretNames.push(`mkt_${workspaceUserId}_${marketplaceId}_${key}`)
      }
    }
  } catch (err) {
    return NextResponse.json(
      {
        error: `Failed to store credentials: ${err instanceof Error ? err.message : 'Unknown error'}`,
      },
      { status: 500 }
    )
  }

  // Upsert marketplace_connections row
  try {
    const [connection] = await db
      .insert(marketplaceConnections)
      .values({
        userId: workspaceUserId,
        marketplaceId,
        displayName: config.name,
        authType: config.authType,
        status: 'connected',
        vaultSecretNames,
      })
      .onConflictDoUpdate({
        target: [marketplaceConnections.userId, marketplaceConnections.marketplaceId],
        set: {
          displayName: config.name,
          authType: config.authType,
          status: 'connected',
          vaultSecretNames,
          updatedAt: new Date(),
        },
      })
      .returning({ id: marketplaceConnections.id })

    return NextResponse.json(
      { connectionId: connection.id, marketplaceId },
      { status: 201 }
    )
  } catch (err) {
    return NextResponse.json(
      {
        error: `Failed to save connection: ${err instanceof Error ? err.message : 'Unknown error'}`,
      },
      { status: 500 }
    )
  }
}

/**
 * DELETE /api/marketplace/credentials?connectionId=xxx
 * or DELETE /api/marketplace/credentials?marketplaceId=xxx[&storeAlias=yyy]
 *
 * Safely verify no orders reference the connection, delete the DB row first,
 * then remove marketplace credentials from Vault and BullMQ schedule.
 */
export async function DELETE(request: NextRequest) {
  // Verify auth
  const supabase = await createClient()
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()

  if (authError || !user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const workspaceUserId = await getWorkspaceUserId(user.id)

  const connectionId = request.nextUrl.searchParams.get('connectionId')?.trim() || undefined
  const marketplaceId = request.nextUrl.searchParams.get('marketplaceId')?.trim() || undefined
  const storeAlias = request.nextUrl.searchParams.get('storeAlias')?.trim() || undefined

  if (!connectionId && !marketplaceId) {
    return NextResponse.json(
      { error: 'connectionId or marketplaceId query parameter is required' },
      { status: 400 }
    )
  }

  const result = await safeDeleteMarketplaceConnection(workspaceUserId, {
    connectionId,
    marketplaceId,
    storeAlias,
  })

  if (!result.ok) {
    return NextResponse.json(
      {
        error: result.error,
        code: result.code,
        ...(typeof result.linkedOrderCount === 'number'
          ? { linkedOrderCount: result.linkedOrderCount }
          : {}),
      },
      { status: result.status },
    )
  }

  revalidatePath('/dashboard')
  revalidatePath('/settings/marketplaces')
  revalidatePath('/orders/collect')
  revalidatePath('/settings/market-settings')

  return NextResponse.json(
    {
      success: true,
      deletedConnectionId: result.deletedConnectionId,
      ...(result.vaultCleanupWarnings ? { warnings: result.vaultCleanupWarnings } : {}),
    },
    { status: 200 },
  )
}
