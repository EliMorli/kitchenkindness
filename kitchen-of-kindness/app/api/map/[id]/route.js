import { NextResponse } from 'next/server';
import { isAdminRequest } from '../../../../lib/adminSession';
import { serverDb } from '../../../../lib/data/serverClient';
import { formatAddress } from '../../../../lib/format';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// The map link behind /m/432: 302 to Google Maps for family #432's address,
// for organizers only (anyone else goes to the admin login). Always resolves
// the family's *current* address at click time.
export async function GET(request, { params }) {
  if (!isAdminRequest(request)) {
    return NextResponse.redirect(new URL('/admin', request.url), 302);
  }
  const { id } = await params;
  const familyId = parseInt(id, 10);
  const db = serverDb();
  if (!Number.isFinite(familyId) || !db) {
    return new NextResponse('Not found', { status: 404 });
  }

  const { data } = await db
    .from('families')
    .select('address, unit, latitude, longitude')
    .eq('family_id', familyId)
    .single();

  if (!data) return new NextResponse('Not found', { status: 404 });

  let q;
  if (data.address) {
    q = formatAddress(data.address, data.unit);
  } else if (data.latitude != null && data.longitude != null) {
    q = `${data.latitude},${data.longitude}`;
  } else {
    return new NextResponse('No address on file', { status: 404 });
  }

  // The Location header holds the address: never keep it in a shared cache.
  return NextResponse.redirect(`https://maps.google.com/?q=${encodeURIComponent(q)}`, {
    status: 302,
    headers: { 'Cache-Control': 'private, no-store' }
  });
}
