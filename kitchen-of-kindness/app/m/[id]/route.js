import { NextResponse } from 'next/server';

// Short map link: /m/432 → family #432's address on Google Maps. Kept short so
// the WhatsApp delivery list stays readable. The address is private, so the
// lookup itself is /api/map/432, behind the admin login (its cookie is only
// sent to /api paths); this link just forwards there.
export async function GET(request, { params }) {
  const { id } = await params;
  const familyId = parseInt(id, 10);
  if (!Number.isFinite(familyId)) {
    return new NextResponse('Not found', { status: 404 });
  }
  return NextResponse.redirect(new URL(`/api/map/${familyId}`, request.url), 302);
}
