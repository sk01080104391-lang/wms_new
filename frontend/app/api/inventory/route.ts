import { NextRequest, NextResponse } from 'next/server';
import { getRustApiUrl } from '../../../lib/rustApi';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;


async function proxy(req: NextRequest, method: string): Promise<NextResponse> {
  const url = new URL(req.url);
  const targetUrl = `${getRustApiUrl()}${url.pathname}${url.search}`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const authorization = req.headers.get('authorization');
  if (authorization) headers.Authorization = authorization;
  const init: RequestInit = { method, headers };

  if (method !== 'GET' && method !== 'DELETE') {
    try { init.body = await req.text(); } catch {}
  }

  const res = await fetch(targetUrl, init);
  const text = await res.text();
  let body: unknown;
  try { body = JSON.parse(text); } catch { body = { error: text || '서버 오류' }; }
  return NextResponse.json(body, { status: res.status });
}

export async function GET(req: NextRequest) {
  try { return await proxy(req, 'GET'); }
  catch { return NextResponse.json({ error: '백엔드 서버 연결 실패' }, { status: 503 }); }
}

export async function POST(req: NextRequest) {
  try { return await proxy(req, 'POST'); }
  catch { return NextResponse.json({ error: '백엔드 서버 연결 실패' }, { status: 503 }); }
}

export async function PATCH(req: NextRequest) {
  try { return await proxy(req, 'PATCH'); }
  catch { return NextResponse.json({ error: '백엔드 서버 연결 실패' }, { status: 503 }); }
}

export async function DELETE(req: NextRequest) {
  try { return await proxy(req, 'DELETE'); }
  catch { return NextResponse.json({ error: '백엔드 서버 연결 실패' }, { status: 503 }); }
}

export async function PUT(req: NextRequest) {
  try { return await proxy(req, 'PUT'); }
  catch { return NextResponse.json({ error: '백엔드 서버 연결 실패' }, { status: 503 }); }
}
